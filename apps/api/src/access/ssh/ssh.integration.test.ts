import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { type AddressInfo, connect as connectTo, createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import type { AccessState, ErrorEnvelope, SshKey, SshOpened } from '@yoke/contracts';
import ssh2, { type Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../../testing/api.ts';
import { LocalMachines } from '../../testing/machines.ts';
import { moveMachine } from '../../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const KEYS = '/api/v1/me/ssh-keys';

let api: TestApi;
let member: TestBrowser;
let admin: TestBrowser;
let machines: LocalMachines;
let sshPort: number;
let echo: Server;
const clients: Client[] = [];

const freePort = async (): Promise<number> => {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
};

beforeAll(async () => {
  machines = await LocalMachines.create();
  sshPort = await freePort();
  api = await startTestApi({
    env: { YOKE_SSH_URL: `ssh://ssh.example.test:${String(sshPort)}`, YOKE_SSH_PORT: String(sshPort) },
  });
  [admin, member] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
  ]);
  echo = createServer((socket) => socket.on('error', () => undefined).pipe(socket));
  echo.listen(0, '127.0.0.1');
  await once(echo, 'listening');
});
afterAll(async () => {
  await api.close();
  echo.close();
  await machines.close();
});
beforeEach(async () => {
  await api.db.owner.deleteFrom('settings_values').execute();
});
afterEach(async () => {
  for (const client of clients.splice(0)) client.end();
  await machines.destroyAll();
});

/** An agent, so that the client asks for forwarding it. */
class NoKeys extends ssh2.BaseAgent {
  getIdentities(callback: (error: undefined, keys: []) => void) {
    callback(undefined, []);
  }
  sign() {
    throw new Error('has no keys');
  }
}

/** Rejects when the server refuses the login. */
async function connect(config: Partial<ConnectConfig>): Promise<Client & { hostKey?: string }> {
  const client: Client & { hostKey?: string } = new ssh2.Client();
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    client.once('ready', resolve).once('error', reject);
    client.connect({
      host: '127.0.0.1',
      port: sshPort,
      hostHash: 'sha256',
      hostVerifier: (hash: string) => {
        client.hostKey = Buffer.from(hash, 'hex').toString('base64').replace(/=+$/, '');
        return true;
      },
      ...config,
    });
  });
  // Being cut off is what many of these are about.
  client.on('error', () => undefined);
  return client;
}

interface Result {
  out: string;
  err: string;
  code: number | null;
  signal: string | undefined;
}
async function resultOf(channel: ClientChannel): Promise<Result> {
  let [out, err] = ['', ''];
  let [code, signal]: [number | null, string | undefined] = [null, undefined];
  channel.on('data', (data: Buffer) => (out += data.toString()));
  channel.stderr.on('data', (data: Buffer) => (err += data.toString()));
  channel.on('exit', (exit: number | null, name?: string) => {
    [code, signal] = [exit, name];
  });
  await once(channel, 'close');
  return { out, err, code, signal };
}
const exec = (client: Client, command: string, options: object = {}) =>
  new Promise<ClientChannel>((resolve, reject) => {
    client.exec(command, options, (error, channel) => {
      if (error) reject(error);
      else resolve(channel);
    });
  });
const run = (client: Client, command: string, options: object = {}) =>
  new Promise<Result>((resolve, reject) => {
    client.exec(command, options, (error, channel) => {
      // At once: everything can have arrived together.
      if (error) reject(error);
      else resultOf(channel).then(resolve, reject);
    });
  });

const openSsh = async (browser: TestBrowser, sessionId: string) => {
  const answer = await browser.post<SshOpened>(`${ORG}/sessions/${sessionId}/ssh`);
  expect(answer.status).toBe(201);
  return answer.body;
};
async function loggedIn() {
  const at = await machines.start(api, member);
  const opened = await openSsh(member, at.sessionId);
  return { ...at, opened, client: await connect({ username: opened.username }) };
}
const setOrganization = async (key: string, value: unknown) => {
  const changes = [{ key, value }];
  expect((await admin.call('PUT', `${ORG}/settings`, { scope: 'organization', changes })).status).toBe(200);
};
const auditOf = async (grantId: string) =>
  (await api.audit())
    .filter(({ detail }) => (detail as { grantId?: string }).grantId === grantId)
    .map(({ action }) => action);

describe('SSH with a name from the product', () => {
  it('runs commands in the directory of the session, with their output, errors and codes', async () => {
    const { client, directory, opened, sessionId } = await loggedIn();
    expect(opened.directory).toBe(directory);
    expect(`SHA256:${client.hostKey ?? ''}`).toBe(opened.server.hostKey.fingerprint);
    expect(opened.server).toMatchObject({ host: 'ssh.example.test', port: sshPort });
    const state = await member.get<AccessState>(`${ORG}/sessions/${sessionId}/access`);
    expect(state.body).toMatchObject({ ssh: { available: true }, sshServer: opened.server });

    expect(await run(client, 'pwd')).toEqual({ out: `${directory}\n`, err: '', code: 0, signal: undefined });
    expect(await run(client, 'echo out; echo err >&2; exit 7')).toMatchObject({
      out: 'out\n',
      err: 'err\n',
      code: 7,
    });
    expect((await run(client, 'env')).out).not.toMatch(/YOKE_|TOKEN/);
    // Input until its end, and more than fits into one frame.
    const large = 'x'.repeat(3 * 1024 * 1024);
    const count = await exec(client, 'wc -c');
    count.end(large);
    expect((await resultOf(count)).out.trim()).toBe(String(large.length));
    expect((await run(client, 'head -c 3000000 /dev/zero | tr "\\0" y')).out.length).toBe(3_000_000);

    const traces = JSON.stringify(await api.audit()) + api.logs.join('');
    expect(traces).not.toContain('/dev/zero');
    expect(traces).not.toContain(opened.username);
    const grants = JSON.stringify(await api.db.owner.selectFrom('access_grants').selectAll().execute());
    expect(grants).not.toContain(opened.username);
  });

  it.each(['stdout', 'stderr'] as const)('sends all of %s to a client that reads late', async (name) => {
    const { client } = await loggedIn();
    const command = `head -c 3000000 /dev/zero | tr "\\0" y${name === 'stderr' ? ' >&2' : ''}`;
    // Nothing reads yet, so the window of the client is full when the command is over.
    const channel = await new Promise<ClientChannel>((resolve, reject) => {
      client.exec(command, (error, opened) => {
        if (error) reject(error);
        else
          opened.once('exit', () => {
            resolve(opened);
          });
      });
    });
    const { out, err } = await resultOf(channel);
    expect((name === 'stdout' ? out : err).length).toBe(3_000_000);
  });

  it('gives a terminal that knows its size, and keeps what was typed at once', async () => {
    const { client, directory } = await loggedIn();
    const shell = await new Promise<ClientChannel>((resolve, reject) => {
      client.shell({ cols: 101, rows: 33, term: 'xterm' }, (error, channel) => {
        if (error) reject(error);
        else resolve(channel);
      });
    });
    let text = '';
    shell.on('data', (data: Buffer) => (text += data.toString()));
    shell.write('stty size; pwd; echo "do""ne"\r');
    await until(() => text.includes('done'), 'the output', 10_000);
    expect(text).toContain('33 101');
    expect(text).toContain(directory);
    shell.setWindow(40, 120, 0, 0);
    await until(() => {
      shell.write('stty size\r');
      return text.includes('40 120');
    }, 'the new size');
    const ended = resultOf(shell);
    shell.write('exit 3\r');
    expect((await ended).code).toBe(3);
  });

  it('transfers files', async () => {
    const { client, directory } = await loggedIn();
    const sftp = await new Promise<SFTPWrapper>((resolve, reject) => {
      client.sftp((error, wrapper) => {
        if (error) reject(error);
        else resolve(wrapper);
      });
    });
    const call = <T>(start: (done: (error: Error | undefined | null, result?: T) => void) => void) =>
      new Promise<T>((resolve, reject) => {
        start((error, result) => {
          if (error) reject(error);
          else resolve(result as T);
        });
      });
    expect(
      await call<string>((done) => {
        sftp.realpath('.', done);
      }),
    ).toBe(directory);
    const content = Buffer.alloc(700_000, 'ab');
    await writeFile(join(machines.baseDir, 'local.bin'), content);
    await call((done) => {
      sftp.fastPut(join(machines.baseDir, 'local.bin'), 'there.bin', done);
    });
    expect((await readFile(join(directory, 'there.bin'))).equals(content)).toBe(true);
    await call((done) => {
      sftp.fastGet('there.bin', join(machines.baseDir, 'back.bin'), done);
    });
    expect((await readFile(join(machines.baseDir, 'back.bin'))).equals(content)).toBe(true);
    await call((done) => {
      sftp.mkdir('a dir', done);
    });
    await call((done) => {
      sftp.rename('there.bin', 'a dir/moved.bin', done);
    });
    // In the order of OpenSSH's client. This one takes the other one with servers that are not OpenSSH.
    await call((done) => {
      sftp.symlink('a dir/link', 'moved.bin', done);
    });
    const names = await call<{ filename: string }[]>((done) => {
      sftp.readdir('a dir', done);
    });
    expect(names.map(({ filename }) => filename).sort()).toEqual(['link', 'moved.bin']);
    expect(
      (
        await call<{ size: number }>((done) => {
          sftp.stat('a dir/link', done);
        })
      ).size,
    ).toBe(content.length);
    await expect(
      call((done) => {
        sftp.stat('nothing', done);
      }),
    ).rejects.toMatchObject({ code: 2 });
    await call((done) => {
      sftp.unlink('a dir/link', done);
    });
    await expect(
      call((done) => {
        sftp.rmdir('a dir', done);
      }),
    ).rejects.toMatchObject({ code: 4 });
  });

  it('forwards ports of the machine and nothing else', async () => {
    const { client, opened } = await loggedIn();
    const { port } = echo.address() as AddressInfo;
    const forward = (host: string, to: number) =>
      new Promise<ClientChannel>((resolve, reject) => {
        client.forwardOut('127.0.0.1', 0, host, to, (error, channel) => {
          if (error) reject(error);
          else resolve(channel);
        });
      });
    const channel = await forward('localhost', port);
    channel.write('hello');
    expect(String(((await once(channel, 'data')) as [Buffer])[0])).toBe('hello');
    await expect(forward('localhost', await freePort())).rejects.toThrow();
    await expect(forward('169.254.169.254', 80)).rejects.toThrow();
    await expect(
      new Promise((resolve, reject) => {
        client.forwardIn('127.0.0.1', 0, (error) => {
          if (error) reject(error);
          else resolve(undefined);
        });
      }),
    ).rejects.toThrow();
    const keys = new NoKeys();
    const forwarding = await connect({ username: opened.username, agent: keys, agentForward: true });
    await expect(run(forwarding, 'true', { agentForward: true })).rejects.toThrow(/agent forwarding/);
    await setOrganization('access.portForwardingEnabled', false);
    await once(channel, 'close');
    // The rest goes on.
    expect((await run(client, 'echo here')).out).toBe('here\n');
  });

  it('is cut at once when the grant is, and the name is worth nothing then', async () => {
    const { client, opened, sessionId } = await loggedIn();
    const busy = await exec(client, 'while :; do echo tick; sleep 0.02; done');
    await once(busy, 'data');
    const cut = once(client, 'close');
    const { status } = await member.call('DELETE', `${ORG}/sessions/${sessionId}/access/${opened.grant.id}`);
    expect(status).toBe(200);
    const from = performance.now();
    await cut;
    expect(performance.now() - from).toBeLessThan(1_500);
    await expect(connect({ username: opened.username })).rejects.toThrow(/authentication/i);
    await until(
      async () => (await auditOf(opened.grant.id)).includes('access.ended'),
      'the end in the audit log',
    );
    expect(await auditOf(opened.grant.id)).toEqual(
      expect.arrayContaining(['access.opened', 'access.connected', 'access.revoked', 'access.ended']),
    );
  });

  it.each([
    ['the setting', () => setOrganization('access.sshEnabled', false)],
    ['the setting for terminals', () => setOrganization('access.terminalEnabled', false)],
    [
      'the machine',
      ({ machine }: Awaited<ReturnType<typeof loggedIn>>) => moveMachine(api, machine, ['idle_deadline']),
    ],
  ])('is cut by a change of %s', async (_name, pull) => {
    const at = await loggedIn();
    const cut = once(at.client, 'close');
    await pull(at);
    await cut;
  });

  it('ends with the sign-in that asked for it', async () => {
    const browser = await api.browser('member@example.test');
    const { sessionId } = await machines.start(api, browser);
    const { username } = await openSsh(browser, sessionId);
    const client = await connect({ username });
    const cut = once(client, 'close');
    await browser.post('/auth/logout');
    await cut;
    await expect(connect({ username })).rejects.toThrow(/authentication/i);
  });

  it('is refused, and says why', async () => {
    const { sessionId, machine } = await machines.start(api, member);
    const refusal = async (browser: TestBrowser) => {
      const { status, body } = await browser.post(`${ORG}/sessions/${sessionId}/ssh`);
      return [status, body.error.code];
    };
    expect(await refusal(await api.browser('member2@example.test'))).toEqual([404, 'not_found']);
    expect(await refusal(admin)).toEqual([403, 'forbidden']);
    await setOrganization('access.sshEnabled', false);
    expect(await refusal(member)).toEqual([422, 'not_allowed_by_policy']);
    await setOrganization('access.sshEnabled', true);
    await moveMachine(api, machine, ['idle_deadline']);
    expect(await refusal(member)).toEqual([409, 'machine_not_running']);
    for (const username of ['root', `y-${'a'.repeat(32)}`, sessionId]) {
      await expect(connect({ username, password: 'x' })).rejects.toThrow(/authentication/i);
    }
  });
});

describe('SSH access in the session', () => {
  const stateOf = async (browser: TestBrowser, sessionId: string) =>
    (await browser.get<AccessState>(`${ORG}/sessions/${sessionId}/access`)).body;
  const connections = async (sessionId: string) =>
    (await stateOf(member, sessionId)).grants.map(({ ssh }) => ssh?.connections);

  it('says who has it, how, and how many connections are open, and never the name', async () => {
    const { sessionId, opened, client } = await loggedIn();
    expect(opened.grant.ssh).toEqual({ by: 'name', key: null, connections: 0 });
    await until(async () => (await connections(sessionId))[0] === 1, 'the first connection');
    const second = await connect({ username: opened.username });
    await until(async () => (await connections(sessionId))[0] === 2, 'the second connection');
    // Admins see that it exists, and may not open any.
    const seen = await stateOf(admin, sessionId);
    expect(seen.ssh).toMatchObject({ available: false, refusal: 'not_owner', directory: null });
    expect(seen.grants).toMatchObject([
      { id: opened.grant.id, kind: 'ssh', ssh: { by: 'name', key: null, connections: 2 } },
    ]);
    expect(JSON.stringify([seen, await stateOf(member, sessionId)])).not.toContain(opened.username);
    client.end();
    second.end();
    await until(async () => (await connections(sessionId))[0] === 0, 'both to be gone');
    expect(await api.db.owner.selectFrom('access_ssh_connections').selectAll().execute()).toEqual([]);
  });

  it('does not count a connection whose api instance died', async () => {
    const { sessionId } = await loggedIn();
    await until(async () => (await connections(sessionId))[0] === 1, 'the connection');
    const seen_at = new Date(api.clock.now().getTime() - 10 * 60_000);
    await api.db.owner.updateTable('access_ssh_connections').set({ seen_at }).execute();
    expect(await connections(sessionId)).toEqual([0]);
  });

  it('ends all at once, for the owner and for admins, and for nobody else', async () => {
    const { sessionId, opened, client } = await loggedIn();
    // Of another sign-in, so that the first name is not replaced.
    const elsewhere = await openSsh(await api.browser('member@example.test'), sessionId);
    const second = await connect({ username: elsewhere.username });
    const stranger = await api.browser('member2@example.test');
    expect((await stranger.call('DELETE', `${ORG}/sessions/${sessionId}/ssh`)).status).toBe(404);
    const from = performance.now();
    const cut = Promise.all([once(client, 'close'), once(second, 'close')]);
    const { status, body } = await admin.call('DELETE', `${ORG}/sessions/${sessionId}/ssh`);
    expect([status, body]).toEqual([200, { ended: 2 }]);
    await cut;
    expect(performance.now() - from).toBeLessThan(1_500);
    for (const { username, grant } of [opened, elsewhere]) {
      await expect(connect({ username })).rejects.toThrow(/authentication/i);
      expect(await auditOf(grant.id)).toEqual(expect.arrayContaining(['access.revoked', 'access.ended']));
    }
    expect((await stateOf(member, sessionId)).grants).toEqual([]);
    expect((await member.call('DELETE', `${ORG}/sessions/${sessionId}/ssh`)).body).toEqual({ ended: 0 });
  });
});

describe('without one-time names', () => {
  it('ends those that were given out, gives out no more, and has both on record', async () => {
    const { sessionId, opened, client } = await loggedIn();
    const cut = once(client, 'close');
    const from = performance.now();
    await setOrganization('access.sshNamesEnabled', false);
    await cut;
    expect(performance.now() - from).toBeLessThan(1_500);
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(connect({ username: opened.username })).rejects.toThrow(/authentication/i);
    }
    const { status, body } = await member.post(`${ORG}/sessions/${sessionId}/ssh`);
    expect([status, body.error]).toMatchObject([
      422,
      {
        code: 'not_allowed_by_policy',
        message: 'one-time SSH names are turned off; add an SSH key in your settings',
        details: { setting: 'access.sshNamesEnabled', scope: 'organization' },
      },
    ]);
    const { ssh } = (await member.get<AccessState>(`${ORG}/sessions/${sessionId}/access`)).body;
    expect(ssh).toMatchObject({ available: true, refusal: null, names: false });

    const refused = (await api.audit()).filter(({ action }) => action === 'access.ssh_name_refused');
    // The login, once although it was tried again, and the request for a new name.
    expect(refused).toHaveLength(2);
    expect(refused.every(({ outcome }) => outcome === 'denied')).toBe(true);
    expect(refused.map(({ detail }) => (detail as { grantId?: string }).grantId)).toContain(opened.grant.id);
    expect(JSON.stringify(await api.audit()) + api.logs.join('')).not.toContain(opened.username);

    // Turned on again, the old name stays dead.
    await setOrganization('access.sshNamesEnabled', true);
    await expect(connect({ username: opened.username })).rejects.toThrow(/authentication/i);
  });

  it('refuses a name at the login too, before anything ended it', async () => {
    const { sessionId } = await machines.start(api, member);
    const { username, grant } = await openSsh(member, sessionId);
    const organization_id = (
      await api.db.owner
        .selectFrom('access_grants')
        .select('organization_id')
        .where('id', '=', grant.id)
        .executeTakeFirstOrThrow()
    ).organization_id;
    await setOrganization('access.sshNamesEnabled', false);
    await until(async () => (await auditOf(grant.id)).includes('access.ended'), 'the end');
    // As if the notification had been lost.
    await api.db.owner
      .updateTable('access_grants')
      .set({ ended_at: null, end_reason: null })
      .where('organization_id', '=', organization_id)
      .where('id', '=', grant.id)
      .execute();
    await expect(connect({ username })).rejects.toThrow(/authentication/i);
  });
});

/** Unlike the library above, it sends the input without waiting for the answer to its request. */
describe('the client of OpenSSH', () => {
  const programs: ReturnType<typeof spawn>[] = [];
  afterEach(() => {
    for (const program of programs.splice(0)) program.kill();
  });
  function openssh(username: string, args: string[] = [], command: string[] = []) {
    const options = ['StrictHostKeyChecking=no', 'UserKnownHostsFile=/dev/null', 'LogLevel=ERROR'];
    const program = spawn('ssh', [
      ...['-F', 'none', '-T', '-p', String(sshPort), ...options.flatMap((option) => ['-o', option])],
      ...args,
      `${username}@127.0.0.1`,
      ...command,
    ]);
    programs.push(program);
    const seen = { out: '', err: '' };
    program.stdout.on('data', (data: Buffer) => (seen.out += data.toString()));
    program.stderr.on('data', (data: Buffer) => (seen.err += data.toString()));
    const ended = once(program, 'close').then(([code]) => ({ ...seen, code: code as number | null }));
    return { program, seen, ended };
  }
  async function machineWithName() {
    const at = await machines.start(api, member);
    return { ...(await openSsh(member, at.sessionId)), ...at };
  }
  /** As a program does with `ssh -D`. */
  async function throughSocks(proxyPort: number, port: number): Promise<Socket> {
    const socket = connectTo(proxyPort, '127.0.0.1');
    socket.write(Buffer.of(5, 1, 0));
    expect([...((await once(socket, 'data')) as [Buffer])[0]]).toEqual([5, 0]);
    socket.write(Buffer.of(5, 1, 0, 1, 127, 0, 0, 1, port >> 8, port & 255));
    expect(((await once(socket, 'data')) as [Buffer])[0][1]).toBe(0);
    return socket;
  }

  it('runs a script from its input, and a command without any', async () => {
    const { username, directory } = await machineWithName();
    const script = openssh(username);
    script.program.stdin.end(`${'# a long script\n'.repeat(5_000)}pwd; echo problem >&2; exit 7\n`);
    expect(await script.ended).toEqual({ out: `${directory}\n`, err: 'problem\n', code: 7 });
    const command = openssh(username, [], ['echo here']);
    command.program.stdin.end();
    expect(await command.ended).toEqual({ out: 'here\n', err: '', code: 0 });
  });

  it('is cut and refused with a name once names are turned off, and goes on with a key', async () => {
    const { username, sessionId } = await machineWithName();
    const key = ssh2.utils.generateKeyPairSync('ed25519', { comment: 'laptop' });
    const added = await member.post<SshKey>(KEYS, { publicKey: key.public });
    const file = join(machines.baseDir, `key-${added.body.id}`);
    await writeFile(file, key.private, { mode: 0o600 });
    const withKey = ['-i', file, '-o', 'IdentitiesOnly=yes'];

    const byName = openssh(username, [], ['while :; do echo tick; sleep 0.05; done']);
    const byKey = openssh(sessionId, withKey, ['echo here; read line; echo "still $line"']);
    await until(() => byName.seen.out !== '' && byKey.seen.out !== '', 'both to be connected', 10_000);
    const { body } = await member.get<AccessState>(`${ORG}/sessions/${sessionId}/access`);
    expect(body.ssh.hasKey).toBe(true);
    expect(body.grants.map(({ ssh }) => ssh)).toEqual(
      expect.arrayContaining([
        { by: 'name', key: null, connections: 1 },
        {
          by: 'key',
          key: { name: 'laptop', fingerprintEnd: added.body.fingerprint.slice(-8) },
          connections: 1,
        },
      ]),
    );

    await setOrganization('access.sshNamesEnabled', false);
    expect((await byName.ended).code).toBe(255);
    const again = openssh(username, [], ['echo here']);
    expect(await again.ended).toMatchObject({
      out: '',
      err: expect.stringContaining('Permission denied') as string,
      code: 255,
    });
    byKey.program.stdin.end('there\n');
    expect(await byKey.ended).toMatchObject({ out: 'here\nstill there\n', code: 0 });
    const fresh = openssh(sessionId, withKey, ['echo new']);
    fresh.program.stdin.end();
    expect(await fresh.ended).toMatchObject({ out: 'new\n', code: 0 });
    await member.call('DELETE', `${KEYS}/${added.body.id}`);
  });

  it('is cut by End access, and the name does not work again', async () => {
    const { username, sessionId, grant } = await machineWithName();
    const open = openssh(username, [], ['while :; do echo tick; sleep 0.05; done']);
    await until(() => open.seen.out !== '', 'the output', 10_000);
    await member.call('DELETE', `${ORG}/sessions/${sessionId}/access/${grant.id}`);
    expect((await open.ended).code).toBe(255);
    expect((await openssh(username, [], ['echo here']).ended).code).toBe(255);
  });

  it('gets output while the script goes on, and reaches ports beside it, as an editor does', async () => {
    const { username } = await machineWithName();
    const { port } = echo.address() as AddressInfo;
    const proxyPort = await freePort();
    const editor = openssh(username, ['-D', `127.0.0.1:${String(proxyPort)}`]);
    editor.program.stdin.write('cat <<END\nstarted\nEND\nwhile sleep 0.1; do echo tick; done\n');
    await until(() => /started\n(tick\n){2}/.test(editor.seen.out), 'the output', 10_000);

    const sockets = await Promise.all(Array.from({ length: 40 }, () => throughSocks(proxyPort, port)));
    const answers = await Promise.all(
      sockets.map(async (socket, index) => {
        socket.write(`hello ${String(index)}`);
        return String(((await once(socket, 'data')) as [Buffer])[0]);
      }),
    );
    expect(answers).toEqual(sockets.map((_, index) => `hello ${String(index)}`));
    // The same name again, while the first connection is open.
    const second = openssh(username, [], ['echo second']);
    second.program.stdin.end();
    expect((await second.ended).out).toBe('second\n');
    expect(editor.program.exitCode).toBeNull();
    for (const socket of sockets) socket.destroy();
  });
});

describe('strangers at the SSH port', () => {
  let port: number;
  let guarded: TestApi;
  const sockets: Socket[] = [];
  beforeAll(async () => {
    port = await freePort();
    guarded = await startTestApi({
      env: { YOKE_SSH_URL: `ssh://ssh.example.test:${String(port)}`, YOKE_SSH_PORT: String(port) },
      timings: { sshLoginMs: 1_000 },
    });
  });
  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.destroy();
  });
  afterAll(() => guarded.close());
  /** Keeps its side open, whatever the server does. */
  const knock = async (says = '') => {
    const socket = connectTo({ port, host: '127.0.0.1', allowHalfOpen: true });
    sockets.push(socket);
    socket.on('error', () => undefined).resume();
    await once(socket, 'connect');
    if (says !== '') socket.write(says);
    return socket;
  };
  const isGone = (socket: Socket) =>
    until(() => {
      // Answered with a reset once nobody holds the other end.
      if (!socket.destroyed) socket.write('x');
      return socket.destroyed;
    }, 'the connection to be dropped');

  it('are dropped when they do not log in, also when they stay silent or never hang up', async () => {
    const from = performance.now();
    await Promise.all([knock(), knock('SSH-2.0-test\r\n')].map(async (socket) => isGone(await socket)));
    expect(performance.now() - from).toBeGreaterThan(900);
  });

  it('do not keep others out: the one who waits longest makes room', async () => {
    const first = await knock();
    for (let count = 0; count < 100; count++) await knock();
    await isGone(first);
    expect(sockets.filter(({ destroyed }) => destroyed)).toHaveLength(1);
  });
});

describe('SSH with a key of the person', () => {
  const newKey = () => ssh2.utils.generateKeyPairSync('ed25519', { comment: 'laptop' });
  const add = (browser: TestBrowser, publicKey: string) =>
    browser.post<SshKey & ErrorEnvelope>(KEYS, { publicKey });

  it('logs in to a session by its ID, until the key is removed', async () => {
    const { sessionId, directory } = await machines.start(api, member);
    const key = newKey();
    const login = () => connect({ username: sessionId, privateKey: key.private });
    await expect(login()).rejects.toThrow(/authentication/i);
    const { status, body } = await add(member, key.public);
    expect([status, body.name, body.type]).toEqual([201, 'laptop', 'ssh-ed25519']);
    expect((await add(member, key.public)).status).toBe(409);

    const client = await login();
    expect((await run(client, 'pwd')).out).toBe(`${directory}\n`);
    // Each connection has a grant of its own, which goes with it.
    const state = async () =>
      (await member.get<AccessState>(`${ORG}/sessions/${sessionId}/access`)).body.grants;
    expect(await state()).toMatchObject([{ kind: 'ssh', openedHere: false, ssh: { by: 'key' } }]);
    client.end();
    await until(async () => (await state()).length === 0, 'the grant to end');

    const second = await login();
    const cut = once(second, 'close');
    expect((await member.call('DELETE', `${KEYS}/${body.id}`)).status).toBe(204);
    await cut;
    await expect(login()).rejects.toThrow(/authentication/i);
    const actions = (await api.audit()).map(({ action }) => action);
    expect(actions).toEqual(expect.arrayContaining(['ssh_key.added', 'ssh_key.removed']));
  });

  it('opens nothing to a key without its private half, or for sessions of others', async () => {
    const { sessionId } = await machines.start(api, member);
    const [mine, theirs] = [newKey(), newKey()];
    const stranger = await api.browser('member2@example.test');
    await add(member, mine.public);
    await add(stranger, theirs.public);
    await expect(connect({ username: sessionId, privateKey: theirs.private })).rejects.toThrow(
      /authentication/i,
    );
    // Offers the public half of one key, and signs with another.
    const agent = new (class extends ssh2.BaseAgent {
      getIdentities(done: (error: Error | undefined, keys?: ssh2.ParsedKey[]) => void) {
        done(undefined, [ssh2.utils.parseKey(mine.public) as ssh2.ParsedKey]);
      }
      sign(...given: unknown[]) {
        const done = given.at(-1) as (error: Error | undefined, signature?: Buffer) => void;
        done(undefined, (ssh2.utils.parseKey(theirs.private) as ssh2.ParsedKey).sign(given[1] as Buffer));
      }
    })();
    await expect(connect({ username: sessionId, agent })).rejects.toThrow(/authentication/i);
  });

  it('says why there is nothing to see while the machine sleeps', async () => {
    const { sessionId, machine } = await machines.start(api, member);
    const key = newKey();
    await add(member, key.public);
    await moveMachine(api, machine, ['idle_deadline']);
    const client = await connect({ username: sessionId, privateKey: key.private });
    expect(await run(client, 'pwd')).toMatchObject({
      out: '',
      err: expect.stringContaining('the machine of the session is not running') as string,
      code: 255,
    });
  });

  it('are public keys of a kind that is good enough', async () => {
    const refused = async (publicKey: string) => {
      const { status, body } = await add(member, publicKey);
      return [status, body.error.message];
    };
    expect(await refused('nonsense')).toEqual([400, 'this is not an SSH public key']);
    expect((await refused(newKey().private))[1]).toMatch(/private key/);
    const weak = ssh2.utils.generateKeyPairSync('rsa', { bits: 1024 });
    expect((await refused(weak.public))[1]).toMatch(/2048 bits/);
    const viewer = await api.browser('member2@example.test');
    const { body } = await add(member, ssh2.utils.generateKeyPairSync('rsa', { bits: 2048 }).public);
    expect(body.type).toBe('ssh-rsa');
    expect((await viewer.call('DELETE', `${KEYS}/${body.id}`)).status).toBe(404);
  });
});
