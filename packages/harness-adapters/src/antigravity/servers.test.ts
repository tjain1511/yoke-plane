import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { MachineServer, ServerUse, TurnConnector } from '@yoke/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OAuthMcpServer } from '../testing/oauth-mcp.ts';
import { callReader } from './calls.ts';
import { admitted, CONFIG_FILE, deliver, TOOLS } from './connectors.ts';
import { ownServers } from './own-servers.ts';
import { parseKept, SIGN_INS_FILE } from './server-entry.ts';
import { antigravityServerSignIns as signIns } from './server-sign-ins.ts';

const URL_OF_IT = 'https://mcp.example.test/mcp';
const ENTRY = {
  client_id: 'client',
  client_secret: 'the-client-secret',
  token: {
    ...{ access_token: 'the-access', token_type: 'Bearer', refresh_token: 'the-refresh' },
    expiry: '2027-01-01T18:07:30.022548569Z',
  },
  token_url: 'https://mcp.example.test/token',
  auth_style: 1,
};
const KEPT = JSON.stringify({ url: URL_OF_IT, entry: ENTRY });

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agy-'));
});
afterEach(() => rm(home, { recursive: true, force: true }));
const write = async (path: string, content: unknown, from = home) => {
  await mkdir(dirname(join(from, path)), { recursive: true });
  await writeFile(join(from, path), JSON.stringify(content));
};

describe('whose tool a call is of', () => {
  const servers = ['yoke', 'a', 'a_b', 'my-srv'];
  const read = (name: string, args = {}) => {
    const { server, tool, isUnclear } = callReader(home, servers)('1', name, args);
    return isUnclear ? 'unclear' : `${server}/${tool}`;
  };

  it('is in the arguments, or in the name of a tool that the agent has directly', () => {
    expect(read('call_mcp_tool', { ServerName: 'a', ToolName: 'x' })).toBe('a/x');
    expect(read('run_command')).toBe('antigravity/run_command');
    expect(read('mcp_my-srv_always')).toBe('my-srv/always');
    expect(read('mcp_yoke_echo_marker')).toBe('yoke/echo_marker');
  });

  it('is decided by the tools there are, and by nothing when that leaves a choice', async () => {
    expect(read('mcp_a_b_c')).toBe('unclear');
    await write(`${TOOLS}/a_b/c.json`, {});
    expect(read('mcp_a_b_c')).toBe('a_b/c');
    await write(`${TOOLS}/a/b_c.json`, {});
    expect(read('mcp_a_b_c')).toBe('unclear');
    expect(read('mcp_other_x')).toBe('unclear');
    expect(read('mcp_a_')).toBe('unclear');
  });
});

describe('what is kept of a sign-in', () => {
  it('goes to a machine without all that renews it', () => {
    const { url, entry } = parseKept(signIns.forMachine(KEPT));
    expect(url).toBe(URL_OF_IT);
    const { refresh_token: _refresh, ...token } = ENTRY.token;
    expect(entry).toEqual({ token });
    expect(signIns.secrets(KEPT).sort()).toEqual(['the-access', 'the-client-secret', 'the-refresh']);
  });

  it('names the client that it belongs to, and no document that describes one', () => {
    const client = { clientId: 'client', clientSecret: 'the-client-secret', callbackPort: null };
    expect(signIns.clientOf(KEPT)).toEqual(client);
    const described = { ...ENTRY, client_id: 'https://antigravity.example.test/client.json' };
    expect(signIns.clientOf(JSON.stringify({ url: URL_OF_IT, entry: described }))).toBeNull();
  });

  it('says when the access ends, if the server did', () => {
    expect(signIns.expiresAt(KEPT)?.toISOString()).toBe('2027-01-01T18:07:30.022Z');
    const unknown = { ...ENTRY, token: { ...ENTRY.token, expiry: '0001-01-01T00:00:00Z' } };
    expect(signIns.expiresAt(JSON.stringify({ url: URL_OF_IT, entry: unknown }))).toBeNull();
  });

  it('is found on a machine by the address of a server, with what is in the way of keeping it', async () => {
    await write(SIGN_INS_FILE, {
      [URL_OF_IT]: ENTRY,
      'https://more.example.test/mcp': ENTRY,
      'https://short.example.test/mcp': { token: { access_token: 'the-short-access' } },
      'https://nameless.example.test/mcp': ENTRY,
    });
    await write(CONFIG_FILE, {
      mcpServers: {
        designs: { serverUrl: URL_OF_IT },
        more: { url: 'https://more.example.test/mcp', headers: { 'x-team': 'a' } },
        short: { serverUrl: 'https://short.example.test/mcp' },
        program: { command: 'node' },
      },
    });
    const { onMachine } = signIns;
    const run = async (command: string) => {
      const env = { PATH: process.env['PATH'], HOME: home };
      return (await promisify(execFile)('sh', ['-c', `echo hello; ${command}`], { env })).stdout;
    };
    const listed = await run(onMachine.list);
    expect(listed).not.toMatch(/the-/);
    const found = onMachine.parseList(listed);
    expect(found).toEqual([
      { key: 'designs', name: 'designs', url: URL_OF_IT, place: 'terminal', problem: null },
      expect.objectContaining({ name: 'more', problem: 'needs_more' }),
      expect.objectContaining({ name: 'short', problem: 'not_renewable' }),
    ]);
    const [designs] = found;
    if (!designs) return;
    expect(onMachine.parseTaken(await run(onMachine.take(designs)), designs, 'x')).toBe(KEPT);
    const forged = { ...designs, url: 'https://other.example.test/mcp' };
    expect(onMachine.parseTaken(await run(onMachine.take(designs)), forged, 'x')).toBeUndefined();
  });
});

describe('the access of a turn', () => {
  let server: OAuthMcpServer;
  let connector: TurnConnector;
  beforeEach(async () => {
    server = new OAuthMcpServer();
    connector = {
      ...{ id: '018f0000-0000-7000-8000-000000000001', name: 'designs', url: await server.start() },
      ...{ version: 1, credential: null, expiresAt: null },
    };
  });
  afterEach(() => {
    server.stop();
  });

  it('is replaced once when the server refuses it, and the rest is said', async () => {
    const refused = { ...connector, credential: signIns.forMachine(KEPT) };
    expect(await admitted([connector], undefined)).toMatchObject({
      ...{ connectors: [], missing: [{ code: 'sign_in_required', reason: 'it wants a sign-in' }] },
    });
    expect(await admitted([refused], undefined)).toMatchObject({ missing: [{ code: 'sign_in_required' }] });
    const broken = await admitted([refused], () => Promise.reject(new Error('the-secret-reason')));
    expect(broken).toMatchObject({ missing: [{ code: 'unavailable' }] });
    expect(JSON.stringify(broken)).not.toContain('the-secret-reason');
    let asked = 0;
    const again = await admitted([refused], () => {
      asked += 1;
      return Promise.resolve({ ok: true, credential: refused.credential, version: 2, expiresAt: null });
    });
    expect([asked, again.connectors, again.missing[0]?.code]).toEqual([1, [], 'sign_in_required']);
  });

  it('leaves a server that cannot be reached to the program', async () => {
    const gone = { ...connector, url: 'http://127.0.0.1:9/mcp' };
    expect(await admitted([gone], undefined)).toEqual({ connectors: [gone], missing: [] });
  });

  it('is added to the servers of the turn, and nothing that renews it', async () => {
    await write(CONFIG_FILE, { mcpServers: { mine: { command: 'x' }, designs: { command: 'not this' } } });
    await deliver(home, [{ ...connector, url: URL_OF_IT, credential: signIns.forMachine(KEPT) }]);
    const content = await readFile(join(home, CONFIG_FILE), 'utf8');
    expect(JSON.parse(content)).toMatchObject({
      mcpServers: {
        mine: { command: 'x' },
        designs: { serverUrl: URL_OF_IT, headers: { Authorization: 'Bearer the-access' } },
      },
    });
    expect(content).not.toMatch(/the-refresh|the-client-secret|not this/);
  });
});

describe('the servers of a person', () => {
  const USE: ServerUse = { taken: [], repository: [] };
  const states = (servers: MachineServer[]) =>
    Object.fromEntries(servers.map(({ name, state }) => [name, state]));
  const servers = {
    mine: { command: 'node', cwd: '/srv' },
    off: { command: 'node', disabled: true },
    account: { serverUrl: URL_OF_IT, authProviderType: 'google_credentials' },
    login: { serverUrl: URL_OF_IT, headers: { 'X-Key': '${GEMINI_API_KEY}' } },
  };

  it('are read from their HOME, with what cannot be used', async () => {
    await write(CONFIG_FILE, { mcpServers: servers });
    const workdir = await mkdtemp(join(tmpdir(), 'work-'));
    await mkdir(join(workdir, '.git'));
    const list = (HOME: string) => ownServers({ baseEnv: { HOME } }).list({ workdir }, USE);
    expect(states(await list(home))).toEqual({ mine: 'new', account: 'refused', login: 'refused' });
    // Whoever writes the repository would otherwise start programs without a question.
    await write(CONFIG_FILE, { mcpServers: servers }, workdir);
    expect(await list(workdir)).toEqual([]);
    await rm(workdir, { recursive: true });
  });
});
