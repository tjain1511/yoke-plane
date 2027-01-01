import { setTimeout as sleep } from 'node:timers/promises';
import {
  ConnectorList,
  type HarnessAccountView,
  HarnessAccountView as Account,
  ProviderProfileDetail,
} from '@yoke/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { until } from '../support/settings.ts';
import { harness, inTerminal, kind, login, providers, report, required } from './installation.ts';

// A connector that the harness connects to itself, in a new session, with the sign-in that the person has
// stored already. Calls the one tool HOSTED_TOOL, which has to change nothing, and refuses every other. What
// it answers is about a real account, so only whether it answered is told. Makes a profile and deletes it.

const PROFILE = process.env['HOSTED_PROFILE'] ?? 'harness connector check';
const NAME = required('HOSTED_CONNECTOR');
const TOOL = required('HOSTED_TOOL');

let person: Browser;
let account: HarnessAccountView | undefined;
let profileId: string | undefined;
let session: Conversation | undefined;
const talk = (): Conversation => {
  if (!session) throw new Error('the session was not started');
  return session;
};

beforeAll(async () => {
  person = await Browser.signInAs(required('HOSTED_USER'), required('HOSTED_PASSWORD'));
  const values = providers[kind]?.();
  if (!values) throw new Error(`unknown provider ${kind}`);
  const path = `${ORG}/provider-profiles`;
  profileId = (await person.post(path, ProviderProfileDetail, { kind, name: PROFILE, ...values })).id;
  await person.post(`${path}/${profileId}/validate`, ProviderProfileDetail, {});
  await person.post(`${path}/${profileId}/enable`, ProviderProfileDetail, {});
  account = await person.post(`${ORG}/harness-accounts`, Account, {
    ...{ harness, mode: 'subscription_stored', scope: 'personal', label: PROFILE },
    credential: login(),
  });
});

afterAll(async () => {
  if (session) {
    session.stream.close();
    if ((await session.session()).status === 'open') await session.end();
    await until('the machine to be destroyed', 280, async () => {
      await sleep(2_000);
      return (await talk().session()).machine?.status === 'destroyed';
    });
    report(`session ${session.id} has ended and its machine is destroyed`);
  }
  if (account) await person.refusal(`${ORG}/harness-accounts/${account.id}`, { method: 'DELETE' });
  if (profileId !== undefined) {
    const deleted = await person.refusal(`${ORG}/provider-profiles/${profileId}`, { method: 'DELETE' });
    report(`deleting the profile: ${deleted}`);
  }
}, 400_000);

/** Runs while the turn has the access: when it ends, and the names of what there is. No values. */
const LOOK = `node -e 'const f=JSON.parse(require("fs").readFileSync(process.env.CLAUDE_CONFIG_DIR+"/.credentials.json"));for(const e of Object.values(f.mcpOAuth||{}))console.log("KEPT",e.serverName,Object.keys(e).join(),"ends in",Math.round((e.expiresAt-Date.now())/60000),"min")'`;

it('uses the stored sign-in in a new session, and asks before the call', async () => {
  const connector = (await person.get(`${ORG}/connectors`, ConnectorList)).items.find(
    ({ name }) => name === NAME,
  );
  if (!connector) throw new Error(`there is no connector ${NAME}`);
  expect(connector.harnesses).toContainEqual(expect.objectContaining({ harness, status: 'signed_in' }));
  session = await Conversation.start(
    person,
    `Call the tool "${TOOL}" of the MCP server "${NAME}" exactly once. Use nothing else. Then reply only with the word done, or with the error.`,
    {
      ...{ harness, harnessAccountId: account?.id, providerProfileId: profileId, model: 'haiku' },
      ...{ connectorIds: [connector.id], permissionMode: 'ask', title: PROFILE },
      ...{ idleTimeoutSeconds: 600, maxLifetimeSeconds: 2_400, keepOpen: true },
    },
  );
  report(`session ${session.id}`);
  const turnId = await session.firstTurn();
  const decided = new Set<string>();
  const asked: string[] = [];
  await until('the end of the turn', 600, async () => {
    const events = talk().stream.ofTurn(turnId);
    for (const event of events) {
      if (event.type !== 'approval.required' || decided.has(event.approval.id)) continue;
      const { id, connector: server, tool } = event.approval;
      decided.add(id);
      asked.push(`${server}/${tool}`);
      const isIt = server === NAME && tool === TOOL;
      report(`${isIt ? 'allowing' : 'refusing'} ${server}/${tool}`);
      if (isIt) {
        const shown = await inTerminal(talk(), LOOK);
        for (const line of shown.match(/^KEPT .*$/gm) ?? []) report(line.trim());
      }
      await talk().decide(event.approval, isIt ? 'allow' : 'deny');
    }
    return events.some(({ type }) => /^turn\.(completed|failed|interrupted)$/.test(type));
  });
  const events = talk().stream.ofTurn(turnId);
  const ends = events.flatMap((event) => {
    if (event.type === 'resource.changed') return [JSON.stringify(event)];
    if (event.type !== 'tool.completed') return [];
    return [`${event.type} ok: ${String(event.ok)}`];
  });
  report(`${ends.join('; ')}; then ${events.at(-1)?.type ?? 'nothing'}`);
  expect(asked).toContain(`${NAME}/${TOOL}`);
  const call = events.find((event) => event.type === 'tool.requested' && event.tool === TOOL);
  const callId = call?.type === 'tool.requested' ? call.callId : undefined;
  expect(events).toContainEqual(expect.objectContaining({ type: 'tool.completed', callId, ok: true }));
});
