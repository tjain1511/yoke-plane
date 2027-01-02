import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  GitAccountView,
  GitConnectStart,
  SecretBindingView,
  SecretSourceView,
  SessionSecretBindingList,
} from '@yoke/contracts';
import { requestEnvironment, withTenant } from '@yoke/db';
import { type GitHostFixture, startGitHostFixture } from '@yoke/testing/git-host';
import { type FakeSts, startFakeSts } from '@yoke/testing/sts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import {
  bootMachine,
  currentMachine,
  moveMachine,
  notifyMachine,
  RawRuntime,
  startRuntime,
} from '../testing/runtime.ts';

// Gate 3 for what a whole machine has of its session (ADR 0057): it gets the values without a turn, and loses
// them within the bound when a right ends. Polling is off, so this also shows that the services are told.

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ORG = '/api/v1/orgs/acme';
const MARK = 'synthetic-machine-value';
const BOUND_MS = 2_000;
const APP = { slug: 'yoke', clientId: 'Iv1.yoke', clientSecret: 'synthetic-git-app-secret' };

let api: TestApi;
let sts: FakeSts;
let host: GitHostFixture;
let admin: TestBrowser;
let member: TestBrowser;
const cleanups: (() => unknown)[] = [];
beforeAll(async () => {
  sts = await startFakeSts();
  host = await startGitHostFixture();
  host.addPerson('ada', 'Ada L.');
  host.addApp({
    ...APP,
    redirectUri: 'http://127.0.0.1:5173/oauth/git/callback',
    installedOn: ['acme/web', 'acme/secret'],
  });
  await host.addRepository({ fullName: 'acme/web', private: true, writers: ['ada'] });
  await host.addRepository({ fullName: 'acme/secret', private: true, writers: ['ada'] });
  api = await startTestApi({
    env: {
      YOKE_STS_ENDPOINT: sts.url,
      YOKE_GITHUB_URL: host.url,
      YOKE_GITHUB_APP_SLUG: APP.slug,
      YOKE_GITHUB_APP_CLIENT_ID: APP.clientId,
      YOKE_GITHUB_APP_CLIENT_SECRET: APP.clientSecret,
    },
  });
  sts.now = () => api.clock.now();
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(async () => {
  await api.close();
  await sts.close();
  await host.close();
});

async function ask<T>(browser: TestBrowser, method: string, path: string, body?: object): Promise<T> {
  const answer = await browser.call<T>(method, `${ORG}${path}`, body);
  if (answer.status >= 400) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
  return answer.body;
}
const settle = (key: string, change: object) =>
  ask(admin, 'PUT', '/settings', { scope: 'organization', changes: [{ key, ...change }] });
/** Until the end of the test. */
async function setting(key: string, value: unknown) {
  cleanups.push(() => settle(key, { clear: true }));
  await settle(key, { value });
}

const fixed = (value: string) => ({ config: { kind: 'static' }, credential: { value } });
async function bind(
  source: object,
  variables: Record<string, string>,
  { mode = 'always', by = admin, scope }: { mode?: string; by?: TestBrowser; scope?: string } = {},
) {
  const made = await ask<SecretSourceView>(by, 'POST', '/secret-sources', {
    name: `source-${randomUUID().slice(0, 8)}`,
    ...(scope && { scope }),
    ...source,
  });
  cleanups.push(() => by.call('DELETE', `${ORG}/secret-sources/${made.id}`));
  const binding = await ask<SecretBindingView>(by, 'POST', '/secret-bindings', {
    sourceId: made.id,
    mode,
    delivery: { type: 'environment', variables },
  });
  return { source: made, binding };
}

async function running(by = member) {
  const session = await api.createSession(by);
  const { token } = await bootMachine(api, session.id);
  const client = await startRuntime(api, token);
  cleanups.push(client.stop);
  return { sessionId: session.id, ...client };
}
type Running = Awaited<ReturnType<typeof running>>;

/** Waits until a program outside of any turn finds this, and no longer than a revocation may take. */
const finds = ({ outside }: Running, name: string, value: string | undefined, limitMs = BOUND_MS) =>
  until(async () => (await outside())[name] === value, `${name} to be ${value ?? 'gone'}`, limitMs);
const bindingsOf = (sessionId: string) =>
  ask<SessionSecretBindingList>(member, 'GET', `/sessions/${sessionId}/secret-bindings`);

async function connectGithub(): Promise<void> {
  const { body } = await member.post<GitConnectStart>(`${ORG}/git/accounts/oauth/start`, {});
  const sent = await fetch(`${body.authorizationUrl}&login=ada`, { redirect: 'manual' });
  const back = new URL(sent.headers.get('location') ?? '');
  await member.fetch('GET', `${back.pathname}${back.search}`);
  cleanups.push(disconnectGithub);
}
async function disconnectGithub(): Promise<void> {
  const { items } = await ask<{ items: GitAccountView[] }>(member, 'GET', '/git/accounts');
  for (const { id } of items) await ask(member, 'DELETE', `/git/accounts/${id}`);
}

describe('gate 3: values on a whole machine', () => {
  it('are there without a turn, follow every change, and go with the binding', async () => {
    const [before, after] = [`${MARK}-before`, `${MARK}-after`];
    const { source, binding } = await bind(fixed(before), { APP_TOKEN: 'value' }, { mode: 'optional' });
    const machine = await running();
    const choose = (bindingIds: string[]) =>
      ask(member, 'PUT', `/sessions/${machine.sessionId}/secret-bindings`, { bindingIds });
    await choose([binding.id]);
    await finds(machine, 'APP_TOKEN', before, 10_000);
    expect((await currentMachine(api, machine.sessionId)).environmentAt).not.toBeNull();
    await ask(admin, 'PUT', `/secret-sources/${source.id}/configuration`, fixed(after));
    await finds(machine, 'APP_TOKEN', after);
    await choose([]);
    await finds(machine, 'APP_TOKEN', undefined);
    await until(
      async () => (await currentMachine(api, machine.sessionId)).environmentAt === null,
      'the runtime to say that they are gone',
    );

    // Names are in the audit log, values nowhere.
    const audit = await api.audit();
    const about = audit.filter(({ action }) => action.startsWith('machine_environment.'));
    expect(about.slice(-2)).toMatchObject([
      { action: 'machine_environment.deliver', detail: { variables: ['APP_TOKEN'], sources: [source.id] } },
      { action: 'machine_environment.remove', detail: { variables: [], removed: ['APP_TOKEN'] } },
    ]);
    const files = await readdir(machine.workdir, { recursive: true, withFileTypes: true });
    const disk = await Promise.all(
      files
        .filter((file) => file.isFile())
        .map((file) => readFile(join(file.parentPath, file.name), 'latin1')),
    );
    const places = {
      audit: JSON.stringify(audit),
      api: api.logs.join(''),
      runtime: machine.logs.join(''),
      disk: disk.join('\n'),
    };
    for (const [where, text] of Object.entries(places)) expect(text.includes(MARK), where).toBe(false);
  });

  it('go when the connection is disabled, or the setting keeps them to turns', async () => {
    const value = `${MARK}-disabled`;
    const { source } = await bind(fixed(value), { APP_TOKEN: 'value' });
    const machine = await running();
    await finds(machine, 'APP_TOKEN', value, 10_000);
    await setting('secrets.availability', 'turn');
    await finds(machine, 'APP_TOKEN', undefined);
    expect(await bindingsOf(machine.sessionId)).toMatchObject({ availability: 'turn' });
    await settle('secrets.availability', { clear: true });
    await finds(machine, 'APP_TOKEN', value);
    await ask(admin, 'PATCH', `/secret-sources/${source.id}`, { status: 'disabled' });
    await finds(machine, 'APP_TOKEN', undefined);
  });

  it('go when their owner may not use connections any more', async () => {
    const value = `${MARK}-owner`;
    await bind(fixed(value), { APP_TOKEN: 'value' });
    const second = await api.browser('member2@example.test');
    const machine = await running(second);
    await finds(machine, 'APP_TOKEN', value, 10_000);
    const { id } = await api.db.owner
      .selectFrom('users')
      .select('id')
      .where('email', '=', 'member2@example.test')
      .executeTakeFirstOrThrow();
    cleanups.push(() => ask(admin, 'PATCH', `/members/${id}`, { role: 'member' }));
    await ask(admin, 'PATCH', `/members/${id}`, { role: 'viewer' });
    await finds(machine, 'APP_TOKEN', undefined);
  });

  it('go before the machine sleeps, and come back when it wakes', async () => {
    const value = `${MARK}-sleep`;
    await bind(fixed(value), { APP_TOKEN: 'value' });
    const machine = await running();
    await finds(machine, 'APP_TOKEN', value, 10_000);
    const pausing = await moveMachine(api, await currentMachine(api, machine.sessionId), ['idle_deadline']);
    // As the worker says it.
    await withTenant(api.db.app, api.acme, (trx) => requestEnvironment(trx, api.acme, pausing.id));
    await finds(machine, 'APP_TOKEN', undefined);
    await until(
      async () => (await currentMachine(api, machine.sessionId)).environmentAt === null,
      'the runtime to say that they are gone',
      BOUND_MS,
    );
    await moveMachine(api, await currentMachine(api, machine.sessionId), ['paused', 'wake']);
    await notifyMachine(api, pausing);
    await finds(machine, 'APP_TOKEN', value);
  });

  it('are renewed before they end, without a turn', async () => {
    const variables = {
      AWS_ACCESS_KEY_ID: 'AWS_ACCESS_KEY_ID',
      AWS_SECRET_ACCESS_KEY: 'AWS_SECRET_ACCESS_KEY',
      AWS_SESSION_TOKEN: 'AWS_SESSION_TOKEN',
    };
    const config = {
      kind: 'aws_role',
      auth: 'access_key',
      region: 'eu-central-1',
      roleArn: 'arn:aws:iam::123456789012:role/synthetic',
    };
    const credential = { accessKeyId: 'AKIASYNTHETIC', secretAccessKey: 'synthetic-secret-access-key' };
    await bind({ config, credential }, variables);
    const machine = await running();
    const first = await until(async () => (await machine.outside())['AWS_SESSION_TOKEN'], 'the first keys');
    expect(await machine.outside()).toMatchObject({ AWS_REGION: 'eu-central-1' });
    // They work for an hour. Before that there are others.
    api.clock.advance(3_500);
    await notifyMachine(api, await currentMachine(api, machine.sessionId));
    await until(async () => {
      const now = (await machine.outside())['AWS_SESSION_TOKEN'];
      return now !== undefined && now !== first;
    }, 'other keys');
  });

  it('tell a person at a shell where to sign in, and nobody else', async () => {
    const config = {
      kind: 'aws_sso',
      startUrl: 'https://synthetic.awsapps.com/start',
      ssoRegion: 'eu-central-1',
      region: 'eu-central-1',
      accountId: '123456789012',
      roleName: 'Synthetic',
    };
    await bind({ config }, { AWS_ACCESS_KEY_ID: 'AWS_ACCESS_KEY_ID' }, { by: member, scope: 'personal' });
    const session = await api.createSession(member);
    const { token } = await bootMachine(api, session.id);
    const raw = await RawRuntime.connect(api, token, { environment: true });
    cleanups.push(() => {
      raw.drop();
    });
    expect(await raw.next('welcome')).toMatchObject({ environment: true });
    const { variables, notices } = await raw.next('environment.set');
    expect(variables).toEqual([]);
    expect(notices).toEqual([expect.stringMatching(/sign.* in again: .*\/o\/acme\/settings\/secrets$/i)]);
  });

  it('are not sent to a runtime that does not know of them, and people see that', async () => {
    await bind(fixed(`${MARK}-old`), { APP_TOKEN: 'value' });
    const session = await api.createSession(member);
    const { token } = await bootMachine(api, session.id);
    const raw = await RawRuntime.connect(api, token);
    cleanups.push(() => {
      raw.drop();
    });
    expect(await raw.next('welcome')).not.toHaveProperty('environment');
    await notifyMachine(api, await currentMachine(api, session.id));
    expect(await bindingsOf(session.id)).toMatchObject({ outdatedMachine: true });
    expect(raw.all('environment.set')).toEqual([]);
  });
});

describe('gate 3: the token of a GitHub connection', () => {
  it('is on the machine until a person, a rule or the end of the connection takes it away', async () => {
    await connectGithub();
    const machine = await running();
    const token = await until(async () => (await machine.outside())['GITHUB_TOKEN'], 'the token');
    expect(host.issued).toContain(token);
    expect(await machine.outside()).toMatchObject({ GH_TOKEN: token });
    const { githubToken } = await bindingsOf(machine.sessionId);
    expect(githubToken).toEqual({ state: 'given', account: 'ada', auth: 'app' });

    const want = (wanted: boolean) =>
      ask<SessionSecretBindingList>(member, 'PUT', `/sessions/${machine.sessionId}/secret-bindings`, {
        bindingIds: [],
        githubToken: wanted,
      });
    expect((await want(false)).githubToken.state).toBe('off');
    await finds(machine, 'GITHUB_TOKEN', undefined);
    await want(true);
    await finds(machine, 'GITHUB_TOKEN', token);

    await setting('git.machineToken', false);
    await finds(machine, 'GITHUB_TOKEN', undefined);
    expect((await bindingsOf(machine.sessionId)).githubToken.state).toBe('setting');
    await settle('git.machineToken', { clear: true });
    await finds(machine, 'GITHUB_TOKEN', token);

    // It would pass by a limit that somebody set.
    await setting('git.repositoryAccess', 'selected');
    await finds(machine, 'GITHUB_TOKEN', undefined);
    expect((await bindingsOf(machine.sessionId)).githubToken.state).toBe('limited');
    await settle('git.repositoryAccess', { clear: true });
    await setting('git.allowedOwners', ['github/acme']);
    await finds(machine, 'GITHUB_TOKEN', undefined);
    await settle('git.allowedOwners', { clear: true });
    await finds(machine, 'GITHUB_TOKEN', token);

    await disconnectGithub();
    await finds(machine, 'GITHUB_TOKEN', undefined);
    expect((await bindingsOf(machine.sessionId)).githubToken).toMatchObject({ state: 'no_account' });
    expect(JSON.stringify(await api.audit())).not.toContain(token);
    expect(`${api.logs.join('')}${machine.logs.join('')}`).not.toContain(token);
  });

  it('gives way to a variable that somebody set, under either name', async () => {
    await connectGithub();
    const machine = await running();
    await until(async () => (await machine.outside())['GITHUB_TOKEN'], 'the token');
    await bind(fixed(`${MARK}-own`), { GH_TOKEN: 'value' });
    await finds(machine, 'GH_TOKEN', `${MARK}-own`);
    expect(await machine.outside()).not.toHaveProperty('GITHUB_TOKEN');
    expect((await bindingsOf(machine.sessionId)).githubToken.state).toBe('own_variable');
  });

  it('is another one before it ends, on every machine that has it', async () => {
    await connectGithub();
    const [one, two] = [await running(), await running()];
    const first = await until(async () => (await one.outside())['GITHUB_TOKEN'], 'the token');
    await finds(two, 'GITHUB_TOKEN', first, 10_000);
    api.clock.advance(host.tokenSeconds - 60);
    await notifyMachine(api, await currentMachine(api, one.sessionId));
    const second = await until(async () => {
      const now = (await one.outside())['GITHUB_TOKEN'];
      return now !== first && now;
    }, 'another token');
    await notifyMachine(api, await currentMachine(api, two.sessionId));
    await finds(two, 'GITHUB_TOKEN', second);
  });
});
