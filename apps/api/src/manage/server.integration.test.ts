import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CreatedApiToken, TokenScope } from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';
import { bootMachine, notifyMachine, startRuntime } from '../testing/runtime.ts';
import { MANAGE_TOOLS } from './tools.ts';

const ORG = '/api/v1/orgs/acme';
const SCOPES: TokenScope[] = [
  'project.read',
  'session.create',
  'session.read_own',
  'session.message',
  'session.end',
  'approval.answer',
];

let api: TestApi;
let admin: TestBrowser;
const cleanups: (() => unknown)[] = [];
beforeAll(async () => {
  api = await startTestApi();
  admin = await api.browser('admin@example.test');
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(() => api.close());

async function token(scopes = SCOPES): Promise<CreatedApiToken> {
  const input = { name: 'Agent', role: 'member', scopes };
  const { status, body } = await admin.post<CreatedApiToken>(`${ORG}/tokens`, input);
  expect(status).toBe(201);
  return body;
}
async function connect(bearer: string) {
  const client = new Client({ name: 'test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(`${api.url}/mcp/v1/manage`), {
    requestInit: { headers: { authorization: `Bearer ${bearer}` } },
  });
  await client.connect(transport);
  cleanups.push(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}, onprogress?: () => void) => {
    const result = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 20_000,
      ...(onprogress && { onprogress, resetTimeoutOnProgress: true }),
    });
    return {
      failed: result.isError === true,
      value: result.structuredContent as Record<string, unknown> & { error: { code: string } },
    };
  };
  return { client, call };
}
/** Boots a machine for the session, and wakes it for new turns as the worker does. */
async function machineFor(sessionId: string) {
  const { machine, token: runtimeToken } = await bootMachine(api, sessionId);
  const runtime = await startRuntime(api, runtimeToken);
  const wake = setInterval(() => void notifyMachine(api, machine), 50);
  cleanups.push(async () => {
    clearInterval(wake);
    await runtime.stop();
  });
}

describe('managing sessions over MCP', () => {
  it('lists its tools with the schemas of the contracts', async () => {
    const { client } = await connect((await token()).token);
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual([
      'list_projects',
      'create_session',
      'send_message',
      'get_session',
      'list_sessions',
      'get_messages',
      'list_pending_approvals',
      'answer_approval',
      'end_session',
    ]);
    const create = tools.find(({ name }) => name === 'create_session');
    expect(create?.inputSchema.required).toEqual(['projectId', 'harness']);
    expect(Object.keys(create?.inputSchema.properties ?? {})).toContain('harnessAccountPoolId');
    expect(MANAGE_TOOLS).toHaveLength(tools.length);
  });

  it('runs a conversation with an approval from start to end', async () => {
    const made = await token();
    const { call } = await connect(made.token);
    const projects = (await call('list_projects')).value as unknown as { items: { id: string }[] };
    const projectId = projects.items[0]?.id;
    const input = {
      projectId,
      harness: 'fake',
      title: 'Over MCP',
      permissionMode: 'ask',
      idempotencyKey: 'one',
    };
    const created = await call('create_session', input);
    expect(created.failed, JSON.stringify(created.value)).toBe(false);
    const sessionId = String(created.value['id']);
    expect((await call('create_session', input)).value['id']).toBe(sessionId);
    const reused = await call('create_session', { ...input, title: 'Other' });
    expect(reused).toMatchObject({ failed: true, value: { error: { code: 'idempotency_key_reused' } } });

    await machineFor(sessionId);
    const answered = await call('send_message', { sessionId, body: 'hello' });
    expect(answered.value).toMatchObject({ status: 'completed', answer: 'Echo: hello', timedOut: false });

    const asked = await call('send_message', { sessionId, body: '/tool github write {"a":1}' });
    expect(asked.value).toMatchObject({ status: 'awaiting_approval', answer: null });
    const pending = (await call('list_pending_approvals', { sessionId })).value as unknown as {
      items: { id: string; tool: string }[];
    };
    expect(pending.items).toEqual(asked.value['pendingApprovals']);
    const approvalId = pending.items[0]?.id;
    const allowed = await call('answer_approval', { sessionId, approvalId, decision: 'allow' });
    expect(allowed.value['status']).toBe('allowed');
    await expect
      .poll(async () => JSON.stringify((await call('get_messages', { sessionId })).value))
      .toContain('assistant');

    const other = { sessionId, body: 'think', model: 'fake-deep', reasoningEffort: 'max' };
    await call('send_message', { ...other, permissionMode: 'plan', wait: false });
    const { value: chosen } = await call('get_session', { sessionId });
    expect(chosen).toMatchObject({ model: 'fake-deep', reasoningEffort: 'max', permissionMode: 'plan' });
    const now = await call('send_message', { sessionId, body: 'later', wait: false });
    expect(Object.keys(now.value).sort()).toEqual(['messageId', 'turnId']);
    const listed = (await call('list_sessions')).value as unknown as { items: { id: string }[] };
    expect(listed.items.map(({ id }) => id)).toEqual([sessionId]);
    expect((await call('end_session', { sessionId })).value['status']).toBe('archived');
    expect((await call('get_session', { sessionId })).value['status']).toBe('archived');
    expect((await call('send_message', { sessionId, body: 'x' })).value.error.code).toBe('session_closed');

    const calls = await api.db.owner
      .selectFrom('audit_log')
      .selectAll()
      .where('action', '=', 'mcp.call')
      .orderBy('id')
      .execute();
    expect(calls.every((entry) => entry.actor_kind === 'api_token')).toBe(true);
    expect(calls.map(({ detail }) => detail['tool'])).toEqual(
      expect.arrayContaining(['list_projects', 'create_session', 'send_message', 'end_session']),
    );
    expect(calls.every(({ detail }) => detail['tokenId'] === made.id)).toBe(true);
    expect(JSON.stringify(calls)).not.toContain('hello');
  });

  it('stops waiting at the limit, reporting progress meanwhile', async () => {
    const { call } = await connect((await token()).token);
    const { value } = await call('create_session', { projectId: api.acme.projectId, harness: 'fake' });
    let progress = 0;
    // No machine comes, so the turn stays queued.
    const args = { sessionId: value['id'], body: 'hello', timeoutSeconds: 6 };
    const waited = await call('send_message', args, () => progress++);
    expect(waited).toMatchObject({ failed: false, value: { status: 'queued', timedOut: true } });
    expect(progress).toBeGreaterThan(0);
  }, 20_000);

  it('allows no more than the token does', async () => {
    const { call } = await connect((await token(['session.create', 'session.message'])).token);
    const { value } = await call('create_session', { projectId: api.acme.projectId, harness: 'fake' });
    const sessionId = value['id'];
    expect((await call('list_projects')).value.error.code).toBe('forbidden');
    expect((await call('end_session', { sessionId })).value.error.code).toBe('forbidden');
    expect((await call('send_message', { sessionId, body: 'x' })).value.error.code).toBe('forbidden');
    expect((await call('send_message', { sessionId, body: 'x', wait: false })).failed).toBe(false);

    const other = await api.createSession(admin);
    const stranger = await connect((await token()).token);
    expect((await stranger.call('get_session', { sessionId: other.id })).value.error.code).toBe('not_found');
    // Input is checked, and nothing in it can change the request that is made.
    const strange = await stranger.call('get_session', { sessionId: `${other.id}/messages` });
    expect(strange.value.error.code).toBe('validation_failed');
    const extra = await stranger.call('list_projects', { orgSlug: 'globex' });
    expect(extra.value.error.code).toBe('validation_failed');
  });

  it('needs an API token, and is not for web pages', async () => {
    const ask = (headers: Record<string, string>, method = 'POST') =>
      fetch(`${api.url}/mcp/v1/manage`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        ...(method === 'POST' && { body: '{}' }),
      }).then(({ status }) => status);
    expect(await ask({})).toBe(401);
    expect(await ask({ cookie: admin.cookie })).toBe(401);
    expect(await ask({ authorization: 'Bearer yk_a_b' })).toBe(401);
    const { token: bearer } = await token();
    expect(await ask({ authorization: `Bearer ${bearer}`, origin: 'https://evil.test' })).toBe(403);
    expect(await ask({}, 'GET')).toBe(405);
  });
});
