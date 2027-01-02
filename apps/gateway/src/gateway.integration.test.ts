import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import {
  type Approval,
  type Artifact,
  ConnectorDetail,
  type PermissionMode,
  type PluginView,
} from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type TestBrowser, until } from '../../api/src/testing/api.ts';
import { bootMachine, moveMachine, startRuntime } from '../../api/src/testing/runtime.ts';
import {
  call,
  gatewayUrlOf,
  openClient,
  ORG,
  type RunningTurn,
  startTestGateway,
  type TestGateway,
  toolNames,
} from './testing/gateway.ts';
import { MARKER_SERVER, type MarkerServer, startMarker } from './testing/marker.ts';

/** Every credential contains this, and nothing but the marker server may ever show it. */
const MARK = 'synthetic-connector-secret';
const TOKENS = { member: `${MARK}-member`, member2: `${MARK}-member2`, team: `${MARK}-team` };

let gateway: TestGateway;
let marker: MarkerServer;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
const cleanups: (() => unknown)[] = [];

beforeAll(async () => {
  marker = await startMarker({ serverId: 'srv', auth: true });
  await marker.setTokens(Object.fromEntries(Object.entries(TOKENS).map(([who, token]) => [token, who])));
  gateway = await startTestGateway({ env: { YOKE_CONNECTOR_MAX_RESPONSE_BYTES: '20000' } });
  const { api } = gateway;
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
  member2 = await api.browser('member2@example.test');
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(async () => {
  await gateway.close();
  await marker.stop();
});

let count = 0;
const allowAll = { defaultEffect: 'allow', allowReadOnly: false, locked: false };
/** A shared connector to the marker server, in which the two members have their own accounts. */
async function connector(extra: object = {}) {
  const created = await gateway.addConnector(admin, {
    name: `marker-${String(++count)}`,
    displayName: 'Marker',
    scope: 'organization',
    transport: 'http',
    url: marker.url,
    auth: 'bearer_token',
    policy: allowAll,
    ...extra,
  });
  if (created.auth !== 'none' && created.credentialMode === 'per_user') {
    await gateway.setCredential(member, created.id, TOKENS.member);
    await gateway.setCredential(member2, created.id, TOKENS.member2);
  }
  return { id: created.id, name: created.name, whoami: `${created.name}__whoami_marker` };
}
/** One that the member added for themselves. */
async function ownConnector(extra: object = {}) {
  const input = { ...extra, scope: 'personal', credentialMode: 'per_user' };
  const created = await gateway.addConnector(member, {
    ...{ name: `marker-${String(++count)}`, displayName: 'Own', transport: 'http', url: marker.url },
    ...{ auth: 'bearer_token', ...input },
  });
  await gateway.setCredential(member, created.id, TOKENS.member);
  return { id: created.id, name: created.name, whoami: `${created.name}__whoami_marker` };
}
async function turn(browser: TestBrowser, connectorIds: string[], mode?: PermissionMode) {
  const running = await gateway.startTurn(browser, connectorIds, mode);
  cleanups.push(() => {
    running.runtime.drop();
  });
  const client = await openClient(running);
  cleanups.push(() => client.close());
  return { ...running, client };
}
const deniedIn = async (sessionId: string) =>
  (await gateway.events(sessionId)).filter((event) => event.type === 'connector.denied');
const statusOf = async ({ start }: RunningTurn) =>
  (
    await gateway.api.db.owner
      .selectFrom('turns')
      .select('status')
      .where('id', '=', start.turnId)
      .executeTakeFirstOrThrow()
  ).status;

it('answers health checks without a token', async () => {
  const health = async (path: string) => {
    const response = await fetch(`${gateway.url}${path}`);
    return [response.status, await response.json()];
  };
  expect(await health('/healthz')).toEqual([200, { service: 'gateway', status: 'ok', checks: {} }]);
  expect(await health('/readyz')).toEqual([
    200,
    { service: 'gateway', status: 'ok', checks: { database: 'ok' } },
  ]);
});

describe('a client that speaks a newer protocol too', () => {
  // The first request of Claude Code 2.1.358, as recorded. Codex 0.179.0 starts with `initialize`.
  const VERSION = '2026-07-28';
  const probe = {
    jsonrpc: '2.0',
    id: 'server-discover-probe-1',
    method: 'server/discover',
    params: { _meta: { 'io.modelcontextprotocol/protocolVersion': VERSION } },
  };

  it('is told in the way of the older protocol, says why in the log, and goes on with it', async () => {
    const one = await connector();
    const running = await turn(member, [one.id]);
    const post = async (body: object, headers: Record<string, string> = {}) => {
      const response = await fetch(gatewayUrlOf(running), {
        method: 'POST',
        headers: {
          accept: 'application/json, text/event-stream',
          'content-type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    };
    const answer = await post(probe, { 'mcp-protocol-version': VERSION, 'mcp-method': 'server/discover' });
    expect(answer.status).toBe(400);
    // -32020 to -32022 would say that this server speaks the newer protocol, so do not go back.
    expect(answer.body).toMatchObject({ error: { code: -32000 } });
    const line = gateway.logs.find(
      (entry) => entry.includes('MCP request refused') && entry.includes(VERSION),
    );
    expect(JSON.parse(line ?? '{}')).toMatchObject({ level: 30, sessionId: running.session.id });

    const clientInfo = { name: 'claude-code', version: '2.1.358' };
    const params = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo };
    expect(await post({ jsonrpc: '2.0', id: 0, method: 'initialize', params })).toMatchObject({
      status: 200,
      body: { result: { protocolVersion: '2025-11-25' } },
    });
  });
});

describe('tools through the gateway', () => {
  it('are listed under the name of their connector and called with the result unchanged', async () => {
    const one = await connector();
    const { client } = await turn(member, [one.id]);
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([`${one.name}__echo_marker`, one.whoami]);
    expect(tools[0]?.inputSchema).toMatchObject({ properties: { marker: { type: 'string' } } });
    expect(await client.callTool({ name: one.whoami, arguments: { marker: 'x' } })).toEqual({
      content: [{ type: 'text', text: 'srv:member:x' }],
      isError: false,
    });
    await client.ping();
  });

  it('come from several connectors, also when one of them is down', async () => {
    const good = await connector();
    const down = await connector({ url: 'http://127.0.0.1:9/mcp', auth: 'none' });
    const { client } = await turn(member, [good.id, down.id]);
    expect(await toolNames(client)).toEqual([`${good.name}__echo_marker`, good.whoami]);
    const { body } = await member.get<ConnectorDetail>(`${ORG}/connectors/${down.id}`);
    expect(body.discovery).toMatchObject({ problem: 'the connector cannot be reached', refreshedAt: null });
  });

  it('are neither listed nor run when the policy denies them, and the session shows why', async () => {
    const one = await connector();
    await gateway.setRule(admin, one.id, {
      level: 'connector',
      tool: 'whoami_marker',
      effect: 'deny',
      locked: true,
    });
    // Has no effect under the lock.
    await gateway.setRule(member, one.id, { level: 'user', tool: 'whoami_marker', effect: 'allow' });
    const { client, session, start } = await turn(member, [one.id]);
    expect(await toolNames(client)).toEqual([`${one.name}__echo_marker`]);
    const before = await marker.calls();
    expect(await call(client, one.whoami)).toMatch(/^ERROR The tool was not run: the policy does not allow/);
    expect(await marker.calls()).toBe(before);
    expect(await deniedIn(session.id)).toEqual([
      {
        v: 1,
        type: 'connector.denied',
        turnId: start.turnId,
        connector: one.name,
        tool: 'whoami_marker',
        reason: 'the policy does not allow this tool',
        code: 'policy_locked',
      },
    ]);
    const audit = (await gateway.api.audit()).filter(({ action }) => action === 'connector.denied');
    expect(audit.at(-1)).toMatchObject({ outcome: 'denied', detail: { connector: one.name } });
  });

  it('that do not exist are refused', async () => {
    const one = await connector();
    const other = await connector();
    const { client, session } = await turn(member, [one.id]);
    for (const name of ['nonsense', `${one.name}__nothing`, other.whoami]) {
      expect(await call(client, name)).toMatch(/^ERROR The tool was not run/);
    }
    expect((await deniedIn(session.id)).map(({ code, reason }) => [code, reason])).toEqual([
      ['unknown_tool', 'there is no such tool'],
      ['unknown_tool', 'the connector has no such tool'],
      ['not_granted', 'this session has no access to the connector'],
    ]);
  });
});

describe('isolation', () => {
  it('uses the credential of the session owner, never that of another user', async () => {
    const one = await connector();
    const [a, b] = [await turn(member, [one.id]), await turn(member2, [one.id])];
    const answers = await Promise.all([
      call(a.client, one.whoami),
      call(b.client, one.whoami),
      call(a.client, one.whoami),
    ]);
    expect(answers).toEqual(['srv:member:m', 'srv:member2:m', 'srv:member:m']);
    // An admin may look at the session, and has no credential. Calls still are the owner's.
    expect((await admin.get(`${ORG}/sessions/${a.session.id}`)).status).toBe(200);
    expect(await call(a.client, one.whoami)).toBe('srv:member:m');
  });

  it('never falls back to a credential of somebody else', async () => {
    const one = await connector();
    const { client, session } = await turn(admin, [one.id]);
    expect(await call(client, one.whoami)).toMatch(/^ERROR .*no credential for the connector/);
    expect(await deniedIn(session.id)).toMatchObject([{ code: 'credential_missing' }]);
  });

  it("uses the organization's credential only for connectors that share one", async () => {
    const one = await connector({ credentialMode: 'shared' });
    const { client } = await turn(member, [one.id]);
    expect(await call(client, one.whoami)).toMatch(/^ERROR .*the organization has no credential/);
    await gateway.setCredential(admin, one.id, TOKENS.team);
    // Nobody could ask for its tools before, so the call does.
    expect(await call(client, one.whoami)).toBe('srv:team:m');
  });

  it('refuses the next call once a credential is revoked, for that user only', async () => {
    const one = await connector();
    const [a, b] = [await turn(member, [one.id]), await turn(member2, [one.id])];
    expect(await call(a.client, one.whoami)).toBe('srv:member:m');
    expect((await member.call('DELETE', `${ORG}/connectors/${one.id}/credential`)).status).toBe(200);
    expect(await call(a.client, one.whoami)).toMatch(/^ERROR .*no credential/);
    expect(await call(b.client, one.whoami)).toBe('srv:member2:m');
  });

  it('uses a rotated credential from the next call on', async () => {
    const one = await connector({ credentialMode: 'shared' });
    await gateway.setCredential(admin, one.id, TOKENS.team);
    const { client } = await turn(member, [one.id]);
    expect(await toolNames(client)).toContain(one.whoami);
    expect(await call(client, one.whoami)).toBe('srv:team:m');
    await gateway.setCredential(admin, one.id, TOKENS.member2);
    expect(await call(client, one.whoami)).toBe('srv:member2:m');
  });

  it('refuses the next call once the grant, the connector or the membership is gone', async () => {
    const one = await connector();
    const a = await turn(member, [one.id]);
    expect(await call(a.client, one.whoami)).toBe('srv:member:m');
    await gateway.grant(member, a.session.id, []);
    expect(await call(a.client, one.whoami)).toMatch(/^ERROR .*no access to the connector/);

    const b = await turn(member2, [one.id]);
    await admin.call('PATCH', `${ORG}/connectors/${one.id}`, { status: 'disabled' });
    expect(await call(b.client, one.whoami)).toMatch(/^ERROR .*is disabled/);
    expect(await deniedIn(b.session.id)).toMatchObject([{ code: 'connector_disabled' }]);
    await admin.call('PATCH', `${ORG}/connectors/${one.id}`, { status: 'active' });
    expect(await call(b.client, one.whoami)).toBe('srv:member2:m');

    const setRole = (role: 'member' | 'viewer') =>
      gateway.api.db.owner
        .updateTable('memberships')
        .set({ role })
        .where('organization_id', '=', gateway.api.acme.organizationId)
        .where('user_id', '=', b.session.ownerUserId)
        .execute();
    await setRole('viewer');
    cleanups.push(() => setRole('member'));
    await expect(call(b.client, one.whoami)).rejects.toThrow(/401|unknown or expired/);
  });

  it('reaches the server of a plugin for as long as the session has the plugin', async () => {
    // Of its own, so that no connector of another test serves it.
    const url = `${marker.url}?of=plugin`;
    const config = { mcpServers: { far: { type: 'http', url } } };
    const content = Buffer.from(JSON.stringify(config)).toString('base64');
    const added = await admin.post<PluginView>(`${ORG}/plugins`, {
      ...{ from: 'upload', name: 'remote', scope: 'organization' },
      upload: { files: [{ path: '.mcp.json', executable: false, content }] },
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const { id } = added.body;
    const one = await connector({ url, plugin: { id, server: 'far', replace: true } });
    const running = await turn(member, [(await connector()).id]);
    const has = async (pluginIds: string[]) => {
      const answer = await member.call('PUT', `${ORG}/sessions/${running.session.id}/plugins`, { pluginIds });
      expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    };
    const set = async (value: boolean) => {
      const change = { scope: 'organization', changes: [{ key: 'plugin.allowServers', value }] };
      expect((await admin.call('PUT', `${ORG}/settings`, change)).status).toBe(200);
    };
    const refused = /^ERROR .*no access to the connector/;
    const { client } = running;
    expect(await toolNames(client)).not.toContain(one.whoami);
    expect(await call(client, one.whoami)).toMatch(refused);
    await has([id]);
    expect(await toolNames(client)).toContain(one.whoami);
    // With the credential of the person, as for every other connector.
    expect(await call(client, one.whoami)).toBe('srv:member:m');
    await set(false);
    expect(await call(client, one.whoami)).toMatch(refused);
    await set(true);
    await admin.call('PATCH', `${ORG}/plugins/${id}`, { status: 'disabled' });
    expect(await call(client, one.whoami)).toMatch(refused);
    await admin.call('PATCH', `${ORG}/plugins/${id}`, { status: 'active' });
    expect(await call(client, one.whoami)).toBe('srv:member:m');
    await admin.call('DELETE', `${ORG}/plugins/${id}`);
    expect(await call(client, one.whoami)).toMatch(refused);
  });

  it('accepts a token for its own session, turn and machine only', async () => {
    const one = await connector();
    const [a, b] = [await turn(member, [one.id]), await turn(member, [one.id])];
    const post = (url: string, headers: Record<string, string> = {}) =>
      fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }).then(({ status }) => status);
    const [urlA, urlB] = [new URL(gatewayUrlOf(a)), new URL(gatewayUrlOf(b))];
    expect(await post(urlA.href)).toBe(200);
    expect(await post(urlA.href, { origin: 'http://127.0.0.1:5173' })).toBe(403);
    const crossed = new URL(urlB);
    crossed.search = urlA.search;
    expect(await post(crossed.href)).toBe(401);
    expect(await post(`${urlA.origin}${urlA.pathname}`)).toBe(401);
    expect(await post(`${urlA.origin}${urlA.pathname}?token=${'x'.repeat(43)}`)).toBe(401);

    // Only a hash is stored.
    const token = urlA.searchParams.get('token') ?? '';
    const stored = await gateway.api.db.owner.selectFrom('gateway_tokens').selectAll().execute();
    expect(stored.length).toBeGreaterThan(1);
    expect(JSON.stringify(stored)).not.toContain(token);

    a.runtime.event(a.start.turnId, 1, { type: 'turn.completed', ok: true, denied: [] });
    await until(async () => (await statusOf(a)) === 'completed', 'the turn to end');
    expect(await post(urlA.href)).toBe(401);

    expect(await post(urlB.href)).toBe(200);
    await moveMachine(gateway.api, { ...b.machine, status: 'running' }, ['end']);
    expect(await post(urlB.href)).toBe(401);
  });

  it('keeps the first address working when a turn is sent again', async () => {
    const one = await connector();
    const session = await gateway.api.createSession(member, { firstMessage: 'x', connectorIds: [one.id] });
    const { RawRuntime } = await import('../../api/src/testing/runtime.ts');
    const { token } = await bootMachine(gateway.api, session.id);
    const first = await RawRuntime.connect(gateway.api, token);
    const starts = [await first.next('turn.start')];
    first.drop();
    const second = await RawRuntime.connect(gateway.api, token);
    cleanups.push(() => {
      second.drop();
    });
    starts.push(await second.next('turn.start'));
    expect(starts[0]?.gatewayUrl).not.toBe(starts[1]?.gatewayUrl);
    for (const start of starts) {
      const client = await openClient({ start });
      expect(await call(client, one.whoami).catch(String)).toMatch(/srv:member:m|no such tool/);
      await client.close();
    }
  });
});

describe('permission modes', () => {
  const asking = { ...allowAll, defaultEffect: 'ask' };
  const pending = async (sessionId: string) =>
    (await member.get<{ items: Approval[] }>(`${ORG}/sessions/${sessionId}/approvals`)).body.items;
  /** Starts a call and returns the question about it. Fails when the call goes through instead. */
  const question = async ({ client, session }: Awaited<ReturnType<typeof turn>>, tool: string) => {
    const result = call(client, tool);
    const through = result.then((text) => {
      throw new Error(`nobody was asked: ${text}`);
    });
    through.catch(() => undefined);
    const [approval] = await Promise.race([
      until(async () => {
        const open = await pending(session.id);
        return open.length > 0 && open;
      }, 'an approval'),
      through,
    ]);
    if (!approval) throw new Error('no approval');
    return { result, approval };
  };
  const answer = (sessionId: string, { id }: Approval, body: object) =>
    member.post<{ error?: { code: string } }>(`${ORG}/sessions/${sessionId}/approvals/${id}`, body);
  const personal = (extra: object = {}) => ownConnector({ policy: asking, ...extra });
  /** As if the server had marked its tools. */
  const markReadOnly = async (connectorId: string) => {
    const { owner } = gateway.api.db;
    const row = owner.selectFrom('connectors').select('tools').where('id', '=', connectorId);
    const tools = ((await row.executeTakeFirstOrThrow()).tools ?? []).map((tool) => ({
      ...tool,
      definition: { ...tool.definition, annotations: { readOnlyHint: true } },
    }));
    await owner
      .updateTable('connectors')
      .set({ tools: JSON.stringify(tools) })
      .where('id', '=', connectorId)
      .execute();
  };

  it('auto asks about a personal connector whose default is to ask, and the call waits', async () => {
    const one = await personal();
    const auto = await turn(member, [one.id], 'auto');
    const before = await marker.calls();
    const { result, approval } = await question(auto, one.whoami);
    expect(approval).toMatchObject({ source: 'gateway', connector: one.name, rememberable: true });
    expect(await marker.calls()).toBe(before);
    expect(await statusOf(auto)).toBe('awaiting_approval');
    expect((await answer(auto.session.id, approval, { decision: 'allow' })).status).toBe(200);
    expect(await result).toBe('srv:member:m');
    // That was for one call.
    const again = await question(auto, one.whoami);
    await answer(auto.session.id, again.approval, { decision: 'deny' });
    expect(await again.result).toMatch(/declined/);
  });

  it('auto asks about shared connectors, with a default, a rule and a lock', async () => {
    const open = await connector({ policy: asking });
    const ruled = await connector();
    await gateway.setRule(admin, ruled.id, {
      ...{ level: 'connector', tool: 'whoami_marker', effect: 'ask', locked: false },
    });
    const locked = await connector({ policy: { ...asking, locked: true } });
    const auto = await turn(member, [open.id, ruled.id, locked.id], 'auto');
    for (const [one, rememberable] of [
      [open, true],
      [ruled, true],
      [locked, undefined],
    ] as const) {
      const { result, approval } = await question(auto, one.whoami);
      expect(approval.rememberable).toBe(rememberable);
      if (!rememberable) {
        const refused = await answer(auto.session.id, approval, { decision: 'allow', remember: 'session' });
        expect(refused.body.error?.code).toBe('validation_failed');
      }
      await answer(auto.session.id, approval, { decision: 'deny' });
      await result;
    }
  });

  it('"for this session" lets later calls of the same tool through, and no other tool', async () => {
    const one = await personal();
    const auto = await turn(member, [one.id], 'auto');
    const { result, approval } = await question(auto, one.whoami);
    // The agent calls it twice at once: one answer is for both.
    const twin = call(auto.client, one.whoami);
    await until(async () => (await pending(auto.session.id)).length === 2, 'both questions');
    const said = await answer(auto.session.id, approval, { decision: 'allow', remember: 'session' });
    expect(said.status).toBe(200);
    expect(await Promise.all([result, twin])).toEqual(['srv:member:m', 'srv:member:m']);
    expect(await pending(auto.session.id)).toEqual([]);
    expect(await statusOf(auto)).toBe('running');
    expect(await call(auto.client, one.whoami)).toBe('srv:member:m');
    const other = await question(auto, `${one.name}__echo_marker`);
    await answer(auto.session.id, other.approval, { decision: 'deny' });
    await other.result;

    const elsewhere = await turn(member, [one.id], 'auto');
    const there = await question(elsewhere, one.whoami);
    await answer(elsewhere.session.id, there.approval, { decision: 'deny' });
    await there.result;
    // A rule that somebody sets afterwards is newer than the answer.
    await gateway.setRule(member, one.id, { level: 'connector', tool: 'whoami_marker', effect: 'ask' });
    const anew = await question(auto, one.whoami);
    await answer(auto.session.id, anew.approval, { decision: 'deny' });
    await anew.result;
  });

  it('a new name of the connector changes nothing for a turn that runs, or for its answers', async () => {
    const one = await personal();
    const rename = (displayName: string) =>
      member.call('PATCH', `${ORG}/connectors/${one.id}`, { displayName });
    const auto = await turn(member, [one.id], 'auto');
    const tools = await toolNames(auto.client);
    const first = await question(auto, one.whoami);
    expect((await rename('Renamed while it asks')).status).toBe(200);
    await answer(auto.session.id, first.approval, { decision: 'allow', remember: 'session' });
    expect(await first.result).toBe('srv:member:m');
    expect((await rename('Renamed once more')).status).toBe(200);
    expect(await call(auto.client, one.whoami)).toBe('srv:member:m');
    expect(await toolNames(auto.client)).toEqual(tools);

    await gateway.setRule(member, one.id, { level: 'connector', tool: 'whoami_marker', effect: 'deny' });
    await rename('Renamed with a rule');
    const next = await turn(member, [one.id], 'auto');
    expect(await call(next.client, one.whoami)).toMatch(/^ERROR/);
  });

  it('a lock that comes later beats an answer for the session, and cannot be answered away', async () => {
    const one = await connector({ policy: asking });
    const auto = await turn(member, [one.id], 'auto');
    const first = await question(auto, one.whoami);
    const lock = { level: 'connector', tool: 'whoami_marker', effect: 'ask', locked: true };
    await gateway.setRule(admin, one.id, lock);
    for (const remember of ['session', 'always']) {
      const refused = await answer(auto.session.id, first.approval, { decision: 'allow', remember });
      expect(refused.body.error?.code).toBe('not_allowed_by_policy');
    }
    // A refused answer changed nothing: the question is still open.
    expect((await answer(auto.session.id, first.approval, { decision: 'allow' })).status).toBe(200);
    await first.result;
    const second = await question(auto, one.whoami);
    await answer(auto.session.id, second.approval, { decision: 'deny' });
    await second.result;
  });

  it('"always" becomes the rule of the person, and counts in new sessions', async () => {
    const shared = await connector({ policy: asking });
    const own = await personal();
    const auto = await turn(member, [shared.id, own.id], 'auto');
    for (const one of [shared, own]) {
      const { result, approval } = await question(auto, one.whoami);
      await answer(auto.session.id, approval, { decision: 'allow', remember: 'always' });
      expect(await result).toBe('srv:member:m');
    }
    const rules = await gateway.api.db.owner
      .selectFrom('connector_tool_rules')
      .select(['connector_id', 'user_id', 'tool', 'effect'])
      .where('connector_id', 'in', [shared.id, own.id])
      .execute();
    const rule = { tool: 'whoami_marker', effect: 'allow' };
    expect(rules).toHaveLength(2);
    expect(rules).toEqual(
      expect.arrayContaining([
        // The person's own for a shared connector, and the only one that there is for a personal one.
        { ...rule, connector_id: shared.id, user_id: auto.session.ownerUserId },
        { ...rule, connector_id: own.id, user_id: null },
      ]),
    );
    const next = await turn(member, [shared.id, own.id], 'auto');
    expect(await call(next.client, shared.whoami)).toBe('srv:member:m');
    expect(await call(next.client, own.whoami)).toBe('srv:member:m');
    const other = await turn(member2, [shared.id], 'auto');
    const result = call(other.client, shared.whoami);
    const list = `${ORG}/sessions/${other.session.id}/approvals`;
    const asked = await until(
      async () => (await member2.get<{ items: Approval[] }>(list)).body.items[0],
      'a question to the other member',
    );
    await member2.post(`${list}/${asked.id}`, { decision: 'deny' });
    await result;
  });

  it('auto runs a tool that is marked as read-only where the connector allows those', async () => {
    const one = await personal({ policy: { ...asking, allowReadOnly: true } });
    const auto = await turn(member, [one.id], 'auto');
    await toolNames(auto.client);
    const before = await question(auto, one.whoami);
    await answer(auto.session.id, before.approval, { decision: 'deny' });
    await before.result;
    await markReadOnly(one.id);
    expect(await call(auto.client, one.whoami)).toBe('srv:member:m');
  });

  it('plan refuses a tool that is not known to only read, also an allowed one', async () => {
    const one = await connector();
    const before = await marker.calls();
    const { client, session } = await turn(member, [one.id], 'plan');
    expect(await call(client, one.whoami)).toMatch(
      /^ERROR The tool was not run: the session is in plan mode/,
    );
    expect(await marker.calls()).toBe(before);
    expect(await deniedIn(session.id)).toMatchObject([{ code: 'plan_mode', tool: 'whoami_marker' }]);
    await markReadOnly(one.id);
    expect(await call(client, one.whoami)).toBe('srv:member:m');
  });
});

describe('approvals (R13)', () => {
  const ask = { ...allowAll, defaultEffect: 'ask' };
  const pending = async (sessionId: string) =>
    until(async () => {
      const { body } = await member.get<{ items: Approval[] }>(`${ORG}/sessions/${sessionId}/approvals`);
      return body.items[0];
    }, 'an approval');
  const answer = (sessionId: string, id: string, decision: string) =>
    member.post(`${ORG}/sessions/${sessionId}/approvals/${id}`, { decision });
  /** A connector that asks, and a call that waits for the answer. */
  async function waiting() {
    const one = await connector({ policy: ask });
    const running = await turn(member, [one.id]);
    await toolNames(running.client);
    const before = await marker.calls();
    const result = call(running.client, one.whoami);
    result.catch(() => undefined);
    const approval = await pending(running.session.id);
    expect(await marker.calls()).toBe(before);
    return { ...running, one, result, approval, before };
  }

  it('hold a call until the user allows it', async () => {
    const { session, one, result, approval, start, runtime, ...rest } = await waiting();
    expect(approval).toMatchObject({
      source: 'gateway',
      connector: one.name,
      tool: 'whoami_marker',
      arguments: { marker: 'm' },
      turnId: start.turnId,
    });
    const running = { session, start, runtime, machine: rest.machine };
    expect(await statusOf(running)).toBe('awaiting_approval');
    expect((await answer(session.id, approval.id, 'allow')).status).toBe(200);
    expect(await result).toBe('srv:member:m');
    expect(await statusOf(running)).toBe('running');
    const types = (await gateway.events(session.id)).map(({ type }) => type);
    expect(types.filter((type) => type !== 'machine.status')).toEqual([
      'message.created',
      'turn.started',
      'approval.required',
      'approval.resolved',
    ]);
    // The answer is the gateway's. The runtime never hears of it.
    expect(runtime.all('approval.resolve')).toEqual([]);
  });

  it('refuse a call the user declines', async () => {
    const { session, result, approval, before } = await waiting();
    await answer(session.id, approval.id, 'deny');
    expect(await result).toBe('ERROR The user declined this tool call.');
    expect(await marker.calls()).toBe(before);
    expect(await deniedIn(session.id)).toEqual([]);
  });

  it('expire without an answer', async () => {
    const { session, result, approval, before } = await waiting();
    gateway.api.clock.advance(3_601);
    // Any event of the session wakes the wait, as the poll would.
    await member.call('PATCH', `${ORG}/sessions/${session.id}`, { title: 'wake' });
    expect(await result).toBe('ERROR Nobody approved this tool call in time.');
    expect(await marker.calls()).toBe(before);
    expect((await answer(session.id, approval.id, 'allow')).status).toBe(409);
    const resolved = (await gateway.events(session.id)).find(({ type }) => type === 'approval.resolved');
    expect(resolved).toMatchObject({ approval: { status: 'expired' } });
  });

  it('wait as long as the setting said when the session was created', async () => {
    const set = async (change: object) => {
      const changes = [{ key: 'session.approvalTimeoutSeconds', ...change }];
      const { status } = await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes });
      expect(status).toBe(200);
    };
    const one = await connector({ policy: ask });
    await set({ value: 60 });
    const running = await turn(member, [one.id]);
    // The open session keeps its value.
    await set({ clear: true });
    await toolNames(running.client);
    const result = call(running.client, one.whoami);
    result.catch(() => undefined);
    const approval = await pending(running.session.id);
    const now = gateway.api.clock.now().getTime();
    expect(Date.parse(approval.expiresAt) - now).toBe(60_000);

    gateway.api.clock.advance(61);
    await member.call('PATCH', `${ORG}/sessions/${running.session.id}`, { title: 'wake' });
    expect(await result).toBe('ERROR Nobody approved this tool call in time.');
  });

  it('are withdrawn when the agent stops waiting', async () => {
    const { session, client, approval, before } = await waiting();
    await client.close();
    await until(
      async () => (await gateway.events(session.id)).some(({ type }) => type === 'approval.resolved'),
      'the approval to be withdrawn',
    );
    expect((await answer(session.id, approval.id, 'allow')).status).toBe(409);
    expect(await marker.calls()).toBe(before);
  });

  it('do not help when access was taken away in the meantime', async () => {
    const { session, result, approval, before } = await waiting();
    await gateway.grant(member, session.id, []);
    await answer(session.id, approval.id, 'allow');
    expect(await result).toMatch(/^ERROR .*no access to the connector/);
    expect(await marker.calls()).toBe(before);
  });

  it('keep the client informed while it waits', async () => {
    const one = await connector({ policy: ask });
    const { client, session } = await turn(member, [one.id]);
    await toolNames(client);
    const progress: number[] = [];
    const result = client.callTool({ name: one.whoami, arguments: { marker: 'm' } }, undefined, {
      // Much shorter than the wait. Only progress keeps the call alive.
      timeout: 1_000,
      resetTimeoutOnProgress: true,
      onprogress: ({ progress: value }) => progress.push(value),
    });
    const approval = await pending(session.id);
    await until(() => progress.length >= 25, 'progress');
    await answer(session.id, approval.id, 'allow');
    expect(await result).toMatchObject({ isError: false });
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
  });
});

describe('changes in the middle of a turn', () => {
  it('reach the next tool list and are announced to clients that listen', async () => {
    const [one, two] = [await connector(), await connector()];
    const { client, session } = await turn(member, [one.id]);
    let announced = 0;
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      announced++;
    });
    expect(await toolNames(client)).toHaveLength(2);
    // The stream of the client opens in the background.
    await until(
      () => gateway.logs.some((line) => line.includes('"GET"') && line.includes(session.id)),
      'GET',
    );
    await until(async () => {
      await gateway.grant(member, session.id, [one.id, two.id]);
      await gateway.grant(member, session.id, [one.id]);
      return announced > 0;
    }, 'an announcement');
    await gateway.grant(member, session.id, [one.id, two.id]);
    expect(await toolNames(client)).toContain(two.whoami);
    expect(await call(client, two.whoami)).toBe('srv:member:m');

    const heard = announced;
    await gateway.setRule(admin, two.id, { level: 'connector', tool: 'whoami_marker', effect: 'deny' });
    await until(() => announced > heard, 'the announcement of a stricter policy');
    expect(await toolNames(client)).not.toContain(two.whoami);
  });
});

describe('discovery', () => {
  const refresh = async (browser: TestBrowser, id: string) => {
    const answer = await browser.call<ConnectorDetail>('POST', `${ORG}/connectors/${id}/refresh`);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return ConnectorDetail.parse(answer.body);
  };

  it('stores the tools and tells what changed since the last time', async () => {
    cleanups.push(() => marker.setTools(['echo_marker', 'whoami_marker']));
    const one = await connector();
    const first = await refresh(member, one.id);
    expect(first.tools.map(({ name, effect, exposedName }) => [name, effect, exposedName])).toEqual([
      ['echo_marker', 'allow', `${one.name}__echo_marker`],
      ['whoami_marker', 'allow', one.whoami],
    ]);
    expect(first.discovery).toMatchObject({ toolCount: 2, changes: null, problem: null });

    gateway.api.clock.advance(60);
    const same = await refresh(member2, one.id);
    expect(same.discovery.hash).toBe(first.discovery.hash);
    expect(same.discovery.changedAt).toBe(first.discovery.changedAt);
    expect(same.discovery.refreshedAt).not.toBe(first.discovery.refreshedAt);
    expect(same.discovery.changes).toEqual({ added: [], removed: [], changed: [] });

    await marker.setTools(['whoami_marker', 'another']);
    const changed = await refresh(member, one.id);
    expect(changed.discovery.changes).toEqual({ added: ['another'], removed: ['echo_marker'], changed: [] });
    expect(changed.discovery.hash).not.toBe(first.discovery.hash);
    expect(changed.discovery.changedAt).toBe(changed.discovery.refreshedAt);
  });

  it('keeps the last list and names the problem when the server refuses', async () => {
    const one = await connector();
    await refresh(member, one.id);
    await gateway.setCredential(member, one.id, `${MARK}-unknown`);
    const failed = await refresh(member, one.id);
    expect(failed.discovery).toMatchObject({
      toolCount: 2,
      problem: 'the connector refused the credential',
    });
  });

  it('needs the credential first, and takes no token but its own, once', async () => {
    const one = await connector();
    expect((await admin.call('POST', `${ORG}/connectors/${one.id}/refresh`)).status).toBe(409);
    const post = (token: string) =>
      fetch(`${gateway.url}/internal/v1/connector-refreshes`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      }).then(({ status }) => status);
    expect(await post('x'.repeat(43))).toBe(401);
    const left = await gateway.api.db.owner.selectFrom('connector_refreshes').selectAll().execute();
    expect(left).toEqual([]);
  });
});

describe('connectors that misbehave', () => {
  let server: Server;
  let url: string;
  let behave: (method: string) => { status?: number; type?: string; body: string } | 'hang';
  beforeAll(async () => {
    server = createServer((request, response) => {
      let text = '';
      request.on('data', (chunk: Buffer) => (text += chunk.toString()));
      request.on('end', () => {
        const { id, method, params } = JSON.parse(text) as { id?: number; method: string; params?: object };
        if (id === undefined) {
          response.writeHead(202).end();
          return;
        }
        const reply = (result: object) => ({ body: JSON.stringify({ jsonrpc: '2.0', id, result }) });
        const inputSchema = { type: 'object' };
        const answer =
          method === 'initialize'
            ? reply({
                protocolVersion: '2025-06-18',
                capabilities: { tools: {} },
                serverInfo: { name: 's', version: '1' },
              })
            : method === 'tools/list'
              ? reply({ tools: [{ name: 'act', inputSchema }] })
              : behave(JSON.stringify({ id, params, auth: request.headers['x-api-key'] }));
        if (answer === 'hang') return;
        const { status, type, body } = { status: 200, type: 'application/json', ...answer };
        response.writeHead(status, { 'content-type': type }).end(body);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/secret-path`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  const rpc = (part: object) => ({ body: JSON.stringify({ jsonrpc: '2.0', id: 2, ...part }) });

  it('fail the call with a message that gives nothing away', async () => {
    const one = await connector({ url, auth: 'static_header', headerName: 'X-Api-Key' });
    const { client } = await turn(member, [one.id]);
    const act = () => call(client, `${one.name}__act`, {});
    await toolNames(client);
    const idOf = (request: string) => (JSON.parse(request) as { id: number }).id;

    behave = (request) =>
      rpc({
        id: idOf(request),
        error: { code: -32000, message: `bad ${TOKENS.member} at ${url}` },
      });
    expect(await act()).toMatch(/^ERROR .*refused the request: .*bad \[redacted\] at \[address\]/);
    behave = () => ({ status: 500, body: `trace with ${TOKENS.member} ${url}` });
    expect(await act()).toBe('ERROR The tool call failed: the connector answered with HTTP status 500.');
    behave = () => ({ status: 403, body: '' });
    expect(await act()).toBe('ERROR The tool call failed: the connector refused the credential.');
    behave = () => ({ body: 'not json' });
    expect(await act()).toMatch(/^ERROR The tool call failed: the connector/);
    const huge = 'x'.repeat(30_000);
    behave = (request) => rpc({ id: idOf(request), result: { content: [{ type: 'text', text: huge }] } });
    expect(await act()).toBe('ERROR The tool call failed: the answer of the connector is too long.');
    behave = () => ({ type: 'text/event-stream', body: `data: ${huge}\n\n` });
    expect(await act()).toBe('ERROR The tool call failed: the answer of the connector is too long.');
    // It still works after all of that, and got the header it asked for.
    behave = (request) =>
      rpc({
        id: idOf(request),
        result: { content: [{ type: 'text', text: String(request.includes(TOKENS.member)) }] },
      });
    expect(await act()).toBe('true');
  });

  it('do not hold a call for ever', async () => {
    const impatient = await startTestGateway({ env: { YOKE_CONNECTOR_CALL_TIMEOUT_SECONDS: '1' } });
    cleanups.push(() => impatient.close());
    const boss = await impatient.api.browser('admin@example.test');
    const { id } = await impatient.addConnector(boss, {
      name: 'slow',
      displayName: 'Slow',
      scope: 'organization',
      transport: 'http',
      url,
      auth: 'none',
      policy: allowAll,
    });
    const running = await impatient.startTurn(boss, [id]);
    cleanups.push(() => {
      running.runtime.drop();
    });
    const client = await openClient(running);
    cleanups.push(() => client.close());
    await toolNames(client);
    behave = () => 'hang';
    expect(await call(client, 'slow__act', {})).toMatch(/^ERROR .*did not answer in time \(1 seconds\)/);
  });

  it('cannot have a private address unless the installation allows it', async () => {
    const strict = await startTestGateway({ env: { YOKE_ALLOW_PRIVATE_CONNECTORS: 'false' } });
    cleanups.push(() => strict.close());
    const boss = await strict.api.browser('admin@example.test');
    for (const [name, address] of [
      ['plain', url],
      ['literal', 'https://127.0.0.1:9443/mcp'],
      ['named', 'https://localhost:9443/mcp'],
    ] as const) {
      const input = { displayName: name, scope: 'organization', transport: 'http', auth: 'none' };
      const { id } = await strict.addConnector(boss, { ...input, name, url: address });
      const { body } = await boss.call<ConnectorDetail>('POST', `${ORG}/connectors/${id}/refresh`);
      expect(body.discovery.problem).toBe("this installation does not allow the connector's address");
    }
    // Nor does one that a plugin names.
    const inside = 'https://127.0.0.1:9443/mcp';
    const content = Buffer.from(JSON.stringify({ mcpServers: { far: { url: inside } } })).toString('base64');
    const plugin = await boss.post<PluginView>(`${ORG}/plugins`, {
      ...{ from: 'upload', name: 'inside', scope: 'organization' },
      upload: { files: [{ path: '.mcp.json', executable: false, content }] },
    });
    const { id } = await strict.addConnector(boss, {
      ...{ name: 'inside', displayName: 'Inside', scope: 'organization', transport: 'http', auth: 'none' },
      ...{ url: inside, plugin: { id: plugin.body.id, server: 'far' } },
    });
    const { body } = await boss.call<ConnectorDetail>('POST', `${ORG}/connectors/${id}/refresh`);
    expect(body.discovery.problem).toBe("this installation does not allow the connector's address");
  });
});

describe('connectors that run a command', () => {
  const stdio = (extra: object = {}) => ({
    transport: 'stdio',
    url: undefined,
    command: 'node',
    args: [MARKER_SERVER, '--stdio'],
    credentialVariable: 'SERVICE_TOKEN',
    ...extra,
  });

  it('get a clean environment and one process per user', async () => {
    // A file in the command's own HOME would be gone with it.
    const dump = `/tmp/yoke-env-${randomUUID()}.json`;
    const one = await connector(stdio({ environment: { MARKER_ENV_DUMP: dump, MARKER_SERVER_ID: 'child' } }));
    const { client } = await turn(member, [one.id]);
    expect(await toolNames(client)).toEqual([`${one.name}__echo_marker`]);
    expect(await call(client, `${one.name}__echo_marker`)).toBe('child:m');
    const names = JSON.parse(await readFile(dump, 'utf8')) as string[];
    expect(names.filter((name) => name !== '__CF_USER_TEXT_ENCODING')).toEqual([
      'HOME',
      'MARKER_ENV_DUMP',
      'MARKER_SERVER_ID',
      'PATH',
      'SERVICE_TOKEN',
    ]);
  });

  it('are refused when the installation turns them off', async () => {
    const off = await startTestGateway({ env: { YOKE_ALLOW_STDIO_CONNECTORS: 'false' } });
    cleanups.push(() => off.close());
    const boss = await off.api.browser('admin@example.test');
    const { id } = await off.addConnector(boss, {
      name: 'cmd',
      displayName: 'Command',
      scope: 'organization',
      transport: 'stdio',
      command: 'node',
      args: [MARKER_SERVER, '--stdio'],
      auth: 'none',
      policy: allowAll,
    });
    const running = await off.startTurn(boss, [id]);
    cleanups.push(() => {
      running.runtime.drop();
    });
    const client = await openClient(running);
    cleanups.push(() => client.close());
    expect(await toolNames(client)).toEqual([]);
    expect(await call(client, 'cmd__echo_marker')).toMatch(/^ERROR .*turned off in this installation/);
  });

  it('that cannot start are a problem of the connector', async () => {
    const one = await connector(
      stdio({ command: '/no/such/program', auth: 'none', credentialVariable: undefined }),
    );
    const { body } = await member.call<ConnectorDetail>('POST', `${ORG}/connectors/${one.id}/refresh`);
    expect(body.discovery.problem).toBe('the connector cannot be reached');
  });
});

it('works from the message of a user to the tool of an unknown server', async () => {
  const one = await connector();
  const session = await gateway.api.createSession(member2, {
    connectorIds: [one.id],
    firstMessage: `/tool yoke ${one.whoami} {"marker":"e2e"}`,
  });
  const { token } = await bootMachine(gateway.api, session.id);
  const { stop, logs } = await startRuntime(gateway.api, token);
  cleanups.push(stop);
  const done = await until(
    async () => (await gateway.events(session.id)).find((event) => event.type === 'turn.completed'),
    'the turn to end',
  );
  expect(done).toMatchObject({ denied: [] });
  const events = await gateway.events(session.id);
  // The harness reports the call. The gateway adds nothing to it.
  expect(events.filter(({ type }) => type.startsWith('tool.'))).toMatchObject([
    { type: 'tool.requested', connector: 'yoke', tool: one.whoami },
    { type: 'tool.completed', ok: true, text: 'srv:member2:e2e' },
  ]);
  expect(events.some(({ type }) => type === 'approval.required')).toBe(false);
  expect(logs.join('')).not.toContain('token=');
});

it('settles open calls when it shuts down', async () => {
  const other = await startTestGateway();
  const boss = await other.api.browser('admin@example.test');
  const { id } = await other.addConnector(boss, {
    name: 'open',
    displayName: 'Open',
    scope: 'organization',
    transport: 'http',
    url: marker.url,
    auth: 'bearer_token',
  });
  await other.setCredential(boss, id, TOKENS.team);
  const running = await other.startTurn(boss, [id]);
  const client = await openClient(running);
  await toolNames(client);
  const result = call(client, 'open__whoami_marker').catch(String);
  await until(
    async () => (await other.events(running.session.id)).some((e) => e.type === 'approval.required'),
    'it',
  );
  const started = performance.now();
  await other.app.close();
  expect(performance.now() - started).toBeLessThan(3_000);
  await result;
  expect((await other.events(running.session.id)).at(-1)).toMatchObject({
    type: 'approval.resolved',
    approval: { status: 'expired' },
  });
  running.runtime.drop();
  await client.close();
  await other.api.close();
});

it('does not wait for clients that left before they were let in', async () => {
  const other = await startTestGateway();
  const boss = await other.api.browser('admin@example.test');
  const running = await other.startTurn(boss, [], 'plan', { workspace: 1 });
  const { port, host, pathname, search } = new URL(gatewayUrlOf(running));
  for (let wait = 0; wait < 20; wait += 1) {
    const socket = connect(Number(port), '127.0.0.1');
    await once(socket, 'connect');
    socket.write(`GET ${pathname}${search} HTTP/1.1\r\nHost: ${host}\r\nAccept: text/event-stream\r\n\r\n`);
    await sleep(wait / 4);
    socket.destroy();
  }
  // Nor for one that opened a connection in advance, as HTTP clients do, and never used it.
  const arrived = once(other.app.server, 'connection');
  const silent = connect(Number(port), '127.0.0.1');
  cleanups.push(() => silent.destroy());
  await arrived;
  const started = performance.now();
  await other.app.close();
  expect(performance.now() - started).toBeLessThan(3_000);
  running.runtime.drop();
  await other.api.close();
});

// Runs last, over everything the tests above did.
it('never logs, stores in the clear or returns a credential or a gateway token', async () => {
  const { api, logs } = gateway;
  const tokens = [
    ...new Set(
      api.logs
        .concat(logs)
        .join('')
        .match(/token=[\w-]{20,}/g) ?? [],
    ),
  ];
  expect(tokens).toEqual([]);
  for (const lines of [api.logs, logs]) {
    expect(lines.length).toBeGreaterThan(20);
    expect(lines.join('')).not.toContain(MARK);
  }
  for (const table of ['events', 'audit_log', 'approvals', 'connectors', 'idempotency_keys'] as const) {
    const rows = await api.db.owner.selectFrom(table).selectAll().execute();
    expect(rows.length, table).toBeGreaterThan(0);
    expect(JSON.stringify(rows), table).not.toContain(MARK);
  }
  for (const browser of [admin, member]) {
    const { body } = await browser.get<{ items: { id: string }[] }>(`${ORG}/connectors`);
    expect(JSON.stringify(body)).not.toContain(MARK);
    expect(body.items.length).toBeGreaterThan(5);
  }
});

describe('the tool for artifacts', () => {
  const start = async () => {
    const running = await gateway.startTurn(member, [], 'plan', { workspace: 1 });
    cleanups.push(() => {
      running.runtime.drop();
    });
    const client = await openClient(running);
    cleanups.push(() => client.close());
    return { ...running, client };
  };

  it('asks the machine to keep a file, without any connector', async () => {
    const { client, runtime, start: turnStart } = await start();
    expect(turnStart.workspace?.maxArtifactBytes).toBeGreaterThan(0);
    expect(await toolNames(client)).toEqual(['register_artifact']);
    const answer = call(client, 'register_artifact', { path: 'chart.svg', title: 'The chart' });
    const { requestId, task, maxSeconds } = await runtime.next('workspace.request');
    expect(task).toEqual({
      ...{ kind: 'keep', path: 'chart.svg', title: 'The chart', turnId: turnStart.turnId },
    });
    expect(maxSeconds).toBeGreaterThan(60);
    const now = '2026-01-02T03:04:05.000Z';
    const artifact: Artifact = {
      ...{ id: randomUUID(), title: 'The chart', path: 'web/chart.svg', bytes: 6, sha256: 'a'.repeat(64) },
      ...{ fileKind: 'text', mediaType: 'image/svg+xml', createdAt: now, updatedAt: now },
    };
    const outcome = { ok: true, answer: { kind: 'keep', artifact } } as const;
    runtime.send({ type: 'workspace.result', requestId, outcome });
    expect(await answer).toBe('Kept as “The chart” (web/chart.svg, 6 bytes).');

    const refused = call(client, 'register_artifact', { path: '/etc/passwd' });
    const second = await runtime.next('workspace.request', 2);
    expect(second.task).toMatchObject({ title: 'passwd' });
    const no = { ok: false, problem: 'not_allowed', error: 'this file cannot be kept' } as const;
    runtime.send({ type: 'workspace.result', requestId: second.requestId, outcome: no });
    expect(await refused).toBe('ERROR The file was not kept: this file cannot be kept.');
    expect(await call(client, 'register_artifact', {})).toMatch(/^ERROR Give the path/);
  });

  it('is not there when a runtime is too old for it', async () => {
    const { id } = await connector();
    const { client } = await turn(member, [id]);
    expect(await toolNames(client)).not.toContain('register_artifact');
    expect(await call(client, 'register_artifact', { path: 'a' })).toMatch(/^ERROR Artifacts are not kept/);
  });
});
