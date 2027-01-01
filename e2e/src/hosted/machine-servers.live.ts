import { setTimeout as sleep } from 'node:timers/promises';
import {
  type HarnessAccountView,
  HarnessAccountView as Account,
  MachineServersView,
  ProviderProfileDetail,
} from '@yoke/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { until } from '../support/settings.ts';
import { harness, inTerminal, kind, login, providers, report, required } from './installation.ts';

// MCP servers of the harness's own configuration, with a real model: one that a person adds in a terminal,
// and one that a public repository names. Makes a profile of its own and deletes it. Two public servers are
// asked one question each.

const PROFILE = process.env['HOSTED_PROFILE'] ?? 'machine-servers check';
const ADDED = { name: 'docs', url: 'https://learn.microsoft.com/api/mcp' };
/** Its `.mcp.json` names one public server. */
const REPOSITORY = 'https://github.com/modelcontextprotocol/servers';

let person: Browser;
let account: HarnessAccountView | undefined;
let profileId: string | undefined;
let session: Conversation | undefined;
const talk = (): Conversation => {
  if (!session) throw new Error('the session was not started');
  return session;
};
const servers = async () =>
  (await person.get(`${talk().path}/machine-servers`, MachineServersView)).servers.map(
    ({ name, origin, state, problem, tools, digest }) => ({ name, origin, state, problem, tools, digest }),
  );

/** Sends a message, allows what is asked, and returns the tools that were called and how that ended. */
async function ask(body: string) {
  const turnId = await talk().send(body);
  return over(turnId);
}
async function over(turnId: string) {
  const decided = new Set<string>();
  await until('the end of the turn', 600, async () => {
    const events = talk().stream.ofTurn(turnId);
    for (const event of events) {
      if (event.type !== 'approval.required' || decided.has(event.approval.id)) continue;
      decided.add(event.approval.id);
      report(`allowing ${event.approval.connector}/${event.approval.tool}`);
      await talk().decide(event.approval, 'allow');
    }
    return events.some(({ type }) => /^turn\.(completed|failed|interrupted)$/.test(type));
  });
  const events = talk().stream.ofTurn(turnId);
  const calls = events.flatMap((event) => {
    if (event.type !== 'tool.requested') return [];
    const end = events.find((other) => other.type === 'tool.completed' && other.callId === event.callId);
    return [{ server: event.connector, tool: event.tool, ok: end?.type === 'tool.completed' && end.ok }];
  });
  const answer = await talk().answer(turnId);
  report(`${JSON.stringify(calls)}: ${JSON.stringify(answer.slice(0, 200))}`);
  return { calls, answer };
}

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

it('offers what the repository names, and does not use it', async () => {
  session = await Conversation.start(person, 'Reply with the word ready. Use no tools.', {
    ...{ harness, harnessAccountId: account?.id, providerProfileId: profileId },
    repository: { host: 'github', url: REPOSITORY },
    ...{ title: PROFILE, idleTimeoutSeconds: 600, maxLifetimeSeconds: 2_400, keepOpen: true },
  });
  report(`session ${session.id}`);
  await over(await session.firstTurn());
  const all = await servers();
  report(JSON.stringify(all));
  expect(all).toMatchObject([{ origin: 'repository', state: 'offered' }]);
  expect(session.stream.all('servers.changed').at(-1)?.news).toEqual([all[0]?.name]);
});

it('uses a server that was added in a terminal', async () => {
  const shown = await inTerminal(talk(), `claude mcp add --transport http ${ADDED.name} ${ADDED.url}`);
  report(`the terminal showed ${JSON.stringify(shown.slice(-400))}`);
  expect((await servers()).find(({ name }) => name === ADDED.name)).toMatchObject({ state: 'new' });
  const { calls } = await ask(
    `Use a search tool of the MCP server "${ADDED.name}" exactly once, to look up "blob storage access tiers". No other tools. Then reply with one sentence.`,
  );
  expect(calls).toContainEqual(expect.objectContaining({ server: ADDED.name, ok: true }));
  const all = await servers();
  report(JSON.stringify(all));
  expect(all.find(({ name }) => name === ADDED.name)).toMatchObject({ state: 'connected' });
});

it('uses the one of the repository once it is enabled', async () => {
  const offered = (await servers()).find(({ state }) => state === 'offered');
  if (!offered) throw new Error('nothing is offered');
  const enable = { ...post({ digests: [offered.digest], enabled: true }), method: 'PUT' };
  expect((await person.call(`${talk().path}/repository-servers`, enable)).status).toBe(204);
  const { calls } = await ask(
    `Use a search tool of the MCP server "${offered.name}" exactly once, to look up "elicitation". No other tools. Then reply with one sentence.`,
  );
  expect(calls).toContainEqual(expect.objectContaining({ server: offered.name, ok: true }));
});
