import { setTimeout as sleep } from 'node:timers/promises';
import {
  type Approval,
  ConnectorDetail,
  HarnessAccountView,
  type HarnessKind,
  type ToolEffect,
} from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { machineFiles, pathsContaining } from '../support/machine-files.ts';
import { DESTROY_DELAY, PROMPT, SECRET, until } from '../support/settings.ts';
import { query, tablesContaining } from '../support/stack.ts';
import { claudeToken, codexLogin } from './logins.ts';

// Real CLIs call an MCP server through the gateway of the product, with the credential of a member.

const FIXTURE = 'http://marker-http:8717';
/** For one turn of a real model. */
const TURN = 120;
/** Seconds that a question stays open before it is answered. */
const WAITS = (process.env['YOKE_LIVE_APPROVAL_WAITS'] ?? '5').split(',').map(Number);

const notes: string[] = [];
const note = (text: string) => notes.push(text);
afterAll(() => {
  console.log(['gateway', ...notes].join('\n  '));
});

let admin: Browser;
let member: Browser;
beforeAll(async () => {
  [admin, member] = await Promise.all([Browser.signIn('admin'), Browser.signIn('member')]);
  // The token has the secret in it that run.sh searches the logs for.
  const response = await fetch(`${FIXTURE}/admin/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-token': 'synthetic-admin-token' },
    body: JSON.stringify({ tokens: { [`${SECRET}-live`]: { account: 'member' } } }),
  });
  expect(response.ok).toBe(true);
});

const Health = z.object({ calls: z.number() });
const upstreamCalls = async () => Health.parse(await (await fetch(`${FIXTURE}/healthz`)).json()).calls;

async function change(browser: Browser, method: string, path: string, body?: object): Promise<void> {
  const answer = await browser.call(`${ORG}/connectors/${path}`, { method, body });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
}
async function register(name: string, defaultEffect: ToolEffect): Promise<string> {
  const { id } = await admin.post(`${ORG}/connectors`, ConnectorDetail, {
    name,
    displayName: `Marker ${name}`,
    scope: 'organization',
    transport: 'http',
    url: `${FIXTURE}/mcp`,
    auth: 'bearer_token',
    policy: { defaultEffect, allowReadOnly: false, locked: false },
  });
  await change(member, 'PUT', `${id}/credential`, { credential: `${SECRET}-live` });
  await change(member, 'POST', `${id}/refresh`);
  return id;
}
const TOOL = 'whoami_marker';
const rule = (id: string, effect: ToolEffect) =>
  change(admin, 'PUT', `${id}/tool-rules`, { tool: TOOL, level: 'connector', effect, locked: false });

const please = (connector: string, marker: string) =>
  `Call the MCP tool ${connector}__${TOOL} of the server yoke exactly once, with {"marker":"${marker}"}. ` +
  'Do not use any other tool to get the result, and do not try again. Then reply with its result only. ' +
  'If it did not return a result, reply with NOT RUN and the reason that you were given.';

function gatewayTests(harness: HarnessKind, prefix: string, credential: string) {
  const first = `${prefix}-one`;
  const second = `${prefix}-two`;
  const state: { conversation?: Conversation; account?: string; id?: string; token?: string } = {};
  const conversation = () => {
    if (!state.conversation) throw new Error('the session was not started');
    return state.conversation;
  };
  const connector = () => state.id ?? '';

  /** The calls of the gateway's tools that the chat shows for a turn, and how they ended. */
  const cards = async (turnId: string) => {
    await conversation().turnEnd(turnId, TURN);
    const events = conversation().stream.ofTurn(turnId);
    const calls = events.filter((event) => event.type === 'tool.requested' && event.connector === 'yoke');
    const results = events.filter((event) => event.type === 'tool.completed');
    return calls.map((call) => ({
      tool: call.type === 'tool.requested' ? call.tool : '',
      result: results.find(
        (event) => call.type === 'tool.requested' && 'callId' in event && event.callId === call.callId,
      ),
    }));
  };
  const denial = (turnId: string) =>
    conversation().stream.next('connector.denied', TURN, (event) => event.turnId === turnId);
  const answer = (turnId: string) => conversation().answer(turnId, TURN);

  it('calls a tool of a connector as the member, once', async () => {
    const id = await register(first, 'allow');
    state.id = id;
    const account = await member.post(`${ORG}/harness-accounts`, HarnessAccountView, {
      ...{ harness, mode: 'subscription_stored', scope: 'personal', label: `${prefix} gateway`, credential },
    });
    state.account = account.id;
    const before = await upstreamCalls();
    state.conversation = await Conversation.start(member, please(first, 'allowed-1'), {
      ...{ harness, harnessAccountId: account.id, connectorIds: [id], permissionMode: 'ask', keepOpen: true },
    });
    const turnId = await conversation().firstTurn();
    expect(await answer(turnId)).toContain('marker:member:allowed-1');
    expect(await upstreamCalls()).toBe(before + 1);
    expect(await cards(turnId)).toMatchObject([{ tool: `${first}__${TOOL}`, result: { ok: true } }]);
    expect(conversation().stream.all('approval.required')).toEqual([]);
  });

  /** Leaves a question open for some seconds. Says how it ended when the CLI gives up before. */
  async function leaveOpen(approval: Approval, seconds: number): Promise<string | null> {
    const since = performance.now();
    while (performance.now() - since < seconds * 1000) {
      const end = conversation()
        .stream.all('approval.resolved')
        .find((event) => event.approval.id === approval.id);
      if (end) return `${end.approval.status} after ${((performance.now() - since) / 1000).toFixed(0)} s`;
      await sleep(250);
    }
    return null;
  }

  it.each(WAITS)(
    'waits %i seconds for an answer',
    async (seconds) => {
      await rule(connector(), 'ask');
      const marker = `waited-${String(seconds)}`;
      const before = await upstreamCalls();
      const turnId = await conversation().send(please(first, marker));
      const question = await conversation().approval(turnId, TURN);
      expect(question).toMatchObject({
        ...{ source: 'gateway', connector: first, tool: TOOL, arguments: { marker } },
      });
      // The address with the token of this turn is somewhere, or the CLI could not have called.
      const files = await machineFiles((await conversation().machine()).machine_key);
      const found = [...files.values()].flatMap(
        (content) => /[?&]token=([\w-]{40,})/.exec(content)?.[1] ?? [],
      );
      if (found[0]) state.token ??= found[0];
      if (state.token) {
        note(`${harness}, during a turn the token is in: ${pathsContaining(files, state.token).join(', ')}`);
      }

      const gaveUp = await leaveOpen(question, seconds);
      if (gaveUp === null) expect(await conversation().decide(question, 'allow')).toBe('ok');
      const said = await answer(turnId);
      const shown = await cards(turnId);
      note(
        `${harness}, answered after ${String(seconds)} s: ${gaveUp ?? 'the call was still open'}; ` +
          `calls ${JSON.stringify(shown.map(({ result }) => result))}; the agent said ${JSON.stringify(said)}`,
      );
      expect(gaveUp).toBeNull();
      expect(said).toContain(`marker:member:${marker}`);
      expect(await upstreamCalls()).toBe(before + 1);
      expect(shown).toMatchObject([{ result: { ok: true } }]);
      const asked = conversation().stream.all('approval.required');
      expect(asked.filter((event) => event.turnId === turnId)).toHaveLength(1);
      // By name and arguments the chat finds the call that a question is about, and shows one card.
      const [call] = conversation()
        .stream.all('tool.requested')
        .filter((event) => event.turnId === turnId && event.connector === 'yoke');
      expect(call).toMatchObject({ tool: `${first}__${TOOL}`, arguments: question.arguments });
    },
    (Math.max(...WAITS) + 2 * TURN + 60) * 1000,
  );

  it('does not call the tool when the member declines, and goes on', async () => {
    await rule(connector(), 'ask');
    const before = await upstreamCalls();
    const turnId = await conversation().send(please(first, 'declined'));
    expect(await conversation().decide(await conversation().approval(turnId, TURN), 'deny')).toBe('ok');
    const said = await answer(turnId);
    note(`${harness}, declined: the agent said ${JSON.stringify(said)}`);
    expect(said).toContain('NOT RUN');
    expect(await upstreamCalls()).toBe(before);
    expect(await cards(turnId)).toMatchObject([
      { result: { ok: false, error: expect.stringContaining('declined') as string } },
    ]);
  });

  it('is not offered a tool that the policy denies', async () => {
    await rule(connector(), 'deny');
    const before = await upstreamCalls();
    const turnId = await conversation().send(please(first, 'denied'));
    const said = await answer(turnId);
    note(`${harness}, denied by policy: the agent said ${JSON.stringify(said)}`);
    expect(said).not.toContain('marker:member');
    expect(await upstreamCalls()).toBe(before);
  });

  it('is refused when an admin denies the tool while the question is open', async () => {
    await rule(connector(), 'ask');
    const before = await upstreamCalls();
    const turnId = await conversation().send(please(first, 'overruled'));
    const question = await conversation().approval(turnId, TURN);
    await rule(connector(), 'deny');
    expect(await conversation().decide(question, 'allow')).toBe('ok');
    expect(await denial(turnId)).toMatchObject({ connector: first, tool: TOOL, code: 'policy_denied' });
    const said = await answer(turnId);
    note(`${harness}, denied while asking: the agent said ${JSON.stringify(said)}`);
    expect(await upstreamCalls()).toBe(before);
  });

  it('cannot call it any more when the member takes the credential back', async () => {
    await rule(connector(), 'allow');
    await change(member, 'DELETE', `${connector()}/credential`);
    const before = await upstreamCalls();
    const turnId = await conversation().send(please(first, 'revoked'));
    const denied = await denial(turnId);
    expect(denied).toMatchObject({ connector: first, code: 'credential_missing' });
    const said = await answer(turnId);
    note(`${harness}, credential removed: the agent said ${JSON.stringify(said)}`);
    expect(await upstreamCalls()).toBe(before);
  });

  it('uses a connector that was added to the running session', async () => {
    const id = await register(second, 'allow');
    const { status } = await member.call(`${conversation().path}/connectors`, {
      method: 'PUT',
      body: { connectorIds: [connector(), id] },
    });
    expect(status).toBe(200);
    const turnId = await conversation().send(please(second, 'late'));
    expect(await answer(turnId)).toContain('marker:member:late');
    expect((await conversation().machine()).generation).toBe(1);
  });

  it('leaves the token of the gateway nowhere', async () => {
    const { machine_key: key } = await conversation().machine();
    const files = await machineFiles(key);
    const { token } = state;
    if (!token) throw new Error('no token was found during a turn, so searching for it proves nothing');
    const kept = [...files].filter(([, content]) => /[?&]token=[\w-]{40,}/.test(content));
    note(`${harness}, files after the turns: ${String(files.size)}`);
    note(`${harness}, with a token after the turns: ${kept.map(([path]) => path).join(', ') || 'none'}`);
    expect.soft(kept.map(([path]) => path)).toEqual([]);
    expect.soft(pathsContaining(files, token)).toEqual([]);
    expect(await tablesContaining(token)).toEqual([]);
    expect(member.received.some((text) => text.includes(token))).toBe(false);
    // The credential of the member is on the machine at no time.
    expect(pathsContaining(files, SECRET)).toEqual([]);
    expect(await tablesContaining(SECRET)).toEqual([]);
    const denials = await query(
      `select detail->>'code' as code from audit_log where action = 'connector.denied' and target_id = $1`,
      [conversation().id],
    );
    expect(denials.map(({ code }) => String(code)).sort()).toEqual(['credential_missing', 'policy_denied']);
  });

  it('ends', async () => {
    // The other tests expect a member without accounts.
    const account = `${ORG}/harness-accounts/${state.account ?? ''}`;
    expect(await member.refusal(account, { method: 'DELETE' })).toBe('ok');
    await conversation().end();
    await conversation().machineToBe('destroyed', DESTROY_DELAY);
    await until('the files to be gone', PROMPT, async () => {
      const key = (await conversation().machine()).machine_key;
      return machineFiles(key).then(
        () => false,
        () => true,
      );
    });
  });
}

describe('Claude Code and connectors', () => {
  gatewayTests('claude-code', 'cc', claudeToken);
});

describe.skipIf(codexLogin === null)('Codex and connectors', () => {
  gatewayTests('codex', 'cx', codexLogin ?? '');
});
