import { randomUUID } from 'node:crypto';
import {
  AwsAccountList,
  AwsRoleList,
  type ErrorEnvelope,
  type Me,
  type SecretBindingView,
  SecretSourceView,
  type SessionSecretBindingList,
} from '@yoke/contracts';
import { type FakeAwsSso, startFakeAwsSso } from '@yoke/testing/aws-sso';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, currentMachine, notifyMachine, RawRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const PORTAL = {
  kind: 'aws_sso',
  startUrl: 'https://example.awsapps.com/start',
  ssoRegion: 'eu-west-1',
  region: 'eu-central-1',
};
const DEPLOY = { ...PORTAL, accountId: '111122223333', accountName: 'Staging', roleName: 'Deploy' };

let api: TestApi;
let sso: FakeAwsSso;
let admin: TestBrowser;
let member: TestBrowser;
/** Every answer of the api, to look for tokens at the end. */
const answers: string[] = [];
const cleanups: (() => unknown)[] = [];
beforeAll(async () => {
  sso = await startFakeAwsSso();
  api = await startTestApi({ env: { YOKE_AWS_SSO_ENDPOINT: sso.url } });
  sso.now = () => api.clock.now();
  admin = await api.browser('admin@example.test');
  member = await api.browser('member@example.test');
});
beforeEach(() => {
  sso.decision = 'waits';
  sso.down = false;
  sso.keySeconds = 3_600;
  sso.renews = true;
  sso.refusal = null;
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
afterAll(async () => {
  await api.close();
  await sso.close();
});

async function ask<T = SecretSourceView>(browser: TestBrowser, method: string, path: string, body?: object) {
  const answer = await browser.call<T & ErrorEnvelope>(method, `${ORG}${path}`, body);
  answers.push(JSON.stringify(answer.body));
  return answer;
}
async function done(browser: TestBrowser, method: string, path: string, body?: object) {
  const answer = await ask(browser, method, path, body);
  if (answer.status >= 400) throw new Error(`${method} ${path}: ${JSON.stringify(answer.body)}`);
  return SecretSourceView.parse(answer.body);
}
const problemOf = async (answer: Promise<{ status: number; body: ErrorEnvelope }>) => {
  const { status, body } = await answer;
  return `${String(status)} ${body.error.message}`;
};

async function create(browser: TestBrowser, extra: object = {}): Promise<string> {
  const source = await done(browser, 'POST', '/secret-sources', {
    name: `aws-${randomUUID().slice(0, 8)}`,
    config: PORTAL,
    ...extra,
  });
  expect(source).toMatchObject({ credential: null, identity: null, signIn: null });
  const path = `/secret-sources/${source.id}`;
  cleanups.push(() => browser.call('DELETE', `${ORG}${path}`));
  return path;
}
async function signIn(browser: TestBrowser, path: string): Promise<SecretSourceView> {
  await done(browser, 'POST', `${path}/aws-sign-in`);
  sso.decision = 'confirms';
  api.clock.advance(2);
  const source = await done(browser, 'POST', `${path}/aws-sign-in/check`);
  expect(source.signIn).toMatchObject({ status: 'signed_in', problem: null, userCode: null });
  return source;
}
const secretsLeft = async (sourceId: string) =>
  (
    await api.db.owner
      .selectFrom('secrets')
      .innerJoin('secret_sources', 'secret_sources.name', 'secrets.name')
      .select('secrets.id')
      .where('secret_sources.id', '=', sourceId)
      .where('secrets.revoked_at', 'is', null)
      .execute()
  ).length;

describe('signing in to AWS for a connection', () => {
  it('shows the code only to the one who asked, and asks AWS only as often as it allows', async () => {
    const path = await create(admin);
    const { signIn: pending } = await done(admin, 'POST', `${path}/aws-sign-in`);
    expect(pending).toMatchObject({
      status: 'pending',
      user: { email: 'admin@example.test' },
      userCode: 'ABCD-EFGH',
      pollSeconds: 1,
    });
    expect(pending?.verificationUri).toMatch(/^https:\/\/device\.sso\..*user_code=ABCD-EFGH$/);
    const polls = () => sso.requests.filter((request) => request === 'POST /token device_code').length;
    const before = polls();
    const check = async () => (await done(admin, 'POST', `${path}/aws-sign-in/check`)).signIn;
    expect((await check())?.status).toBe('pending');
    expect(polls() - before).toBe(0);
    api.clock.advance(2);
    sso.hurried = true;
    expect(await check()).toMatchObject({ status: 'pending', pollSeconds: 6 });
    api.clock.advance(2);
    expect((await check())?.status).toBe('pending');
    expect(polls() - before).toBe(1);
    // AWS is away for a moment: nothing is lost.
    api.clock.advance(6);
    sso.down = true;
    expect((await check())?.status).toBe('pending');
    sso.down = false;

    // Another administrator sees who it is, and not the code.
    const { user } = (await member.get<Me>('/api/v1/me')).body;
    const become = (role: 'admin' | 'member') =>
      api.db.owner.updateTable('memberships').set({ role }).where('user_id', '=', user.id).execute();
    cleanups.push(() => become('member'));
    await become('admin');
    expect((await done(member, 'GET', path)).signIn).toMatchObject({
      user: { email: 'admin@example.test' },
      userCode: null,
      verificationUri: null,
    });
    sso.decision = 'denies';
    api.clock.advance(7);
    expect(await check()).toMatchObject({ status: 'ended', problem: 'the request was denied in AWS' });
    expect(await secretsLeft(path.split('/').at(-1) ?? '')).toBe(0);
  });

  it('offers the accounts and permission sets of whoever signed in, to them alone', async () => {
    const path = await create(admin);
    expect(await problemOf(ask(admin, 'GET', `${path}/aws-accounts`))).toBe(
      '409 nobody has signed in to AWS for it yet',
    );
    await signIn(admin, path);
    const accounts = AwsAccountList.parse((await ask(admin, 'GET', `${path}/aws-accounts`)).body);
    expect(accounts.items.map(({ name }) => name)).toEqual(['Production', 'Staging']);
    const roles = await ask(admin, 'GET', `${path}/aws-accounts/111122223333/roles`);
    expect(AwsRoleList.parse(roles.body).items).toEqual([{ name: 'Deploy' }, { name: 'ReadOnly' }]);
    expect((await done(admin, 'POST', `${path}/validate`)).validation.problem).toMatch(/no account/);
    const chosen = await done(admin, 'PUT', `${path}/configuration`, { config: DEPLOY });
    expect(chosen.signIn?.status).toBe('signed_in');
    expect((await done(admin, 'POST', `${path}/validate`)).validation.problem).toBeNull();
    // A login belongs to its portal.
    const moved = { ...DEPLOY, startUrl: 'https://other.awsapps.com/start' };
    expect((await done(admin, 'PUT', `${path}/configuration`, { config: moved })).signIn).toBeNull();
    expect(await secretsLeft(chosen.id)).toBe(0);
    await until(() => sso.requests.includes('POST /logout'), 'the login to end at AWS too');
  });

  it('ends when somebody else chooses another account of theirs', async () => {
    const path = await create(admin);
    await signIn(admin, path);
    await done(admin, 'PUT', `${path}/configuration`, { config: DEPLOY });
    const { user } = (await member.get<Me>('/api/v1/me')).body;
    // As if the other member had signed in.
    await api.db.owner.updateTable('aws_sign_ins').set({ user_id: user.id }).execute();
    expect(await problemOf(ask(admin, 'GET', `${path}/aws-accounts`))).toMatch(/^409 only whoever signed in/);
    const elsewhere = { ...DEPLOY, region: 'eu-west-1' };
    const kept = await done(admin, 'PUT', `${path}/configuration`, { config: elsewhere });
    expect(kept.signIn?.status).toBe('signed_in');
    const other = { ...DEPLOY, accountId: '444455556666', accountName: 'Production', roleName: 'ReadOnly' };
    expect((await done(admin, 'PUT', `${path}/configuration`, { config: other })).signIn).toBeNull();
  });

  it('can be ended, and is for members only with a connection of their own', async () => {
    const shared = await create(admin);
    expect((await ask(member, 'POST', `${shared}/aws-sign-in`)).status).toBe(403);
    const own = await create(member, { scope: 'personal' });
    expect((await ask(admin, 'POST', `${own}/aws-sign-in`)).status).toBe(404);
    await signIn(member, own);
    expect((await done(member, 'DELETE', `${own}/aws-sign-in`)).signIn).toBeNull();
    expect(await secretsLeft(own.split('/').at(-1) ?? '')).toBe(0);
    const plain = await ask(admin, 'POST', '/secret-sources', {
      name: `fixed-${randomUUID()}`,
      config: { kind: 'static' },
      credential: { value: 'x' },
    });
    expect((await ask(admin, 'POST', `/secret-sources/${plain.body.id}/aws-sign-in`)).status).toBe(409);
    const actions = (await api.audit()).map(({ action, outcome }) => `${action} ${outcome}`);
    for (const action of ['sign_in ok', 'sign_in failed', 'sign_out ok']) {
      expect(actions).toContain(`secret_source.${action}`);
    }
  });
});

describe('sessions with such a connection', () => {
  /** Runs one turn as far as its start: the keys that it was given, and why it has none. */
  async function turn(client: RawRuntime, sessionId: string) {
    const { turnId } = await api.post(member, sessionId, 'hello');
    await notifyMachine(api, await currentMachine(api, sessionId));
    return until(async () => {
      const start = client.all('turn.start').find((frame) => frame.turnId === turnId);
      if (start) {
        client.event(turnId, 1, { type: 'session.started', harnessSessionId: 'raw' });
        client.event(turnId, 2, { type: 'turn.completed', ok: true, denied: [] });
        await until(async () => (await statusOf(turnId)).status === 'completed', 'the turn to end');
        const [missing] = start.unavailable ?? [];
        return missing ? `${missing.name}: ${missing.reason}` : start.secretEnv;
      }
      const { status, error } = await statusOf(turnId);
      return status === 'failed' && String(error);
    }, 'the turn to start or fail');
  }
  const statusOf = (turnId: string) =>
    api.db.owner
      .selectFrom('turns')
      .select(['status', 'error'])
      .where('id', '=', turnId)
      .executeTakeFirstOrThrow();

  async function connected() {
    const path = await create(member, { scope: 'personal' });
    await signIn(member, path);
    const source = await done(member, 'PUT', `${path}/configuration`, { config: DEPLOY });
    await ask<SecretBindingView>(member, 'POST', '/secret-bindings', {
      sourceId: source.id,
      mode: 'always',
      delivery: { type: 'environment', variables: { AWS_SESSION_TOKEN: 'AWS_SESSION_TOKEN' } },
    });
    const session = await api.createSession(member);
    const { token } = await bootMachine(api, session.id);
    const client = await RawRuntime.connect(api, token);
    cleanups.push(() => {
      client.drop();
    });
    await client.next('welcome');
    return { path, source, client, sessionId: session.id };
  }
  const why = (source: SecretSourceView, reason: string) => `${source.name}: ${reason}`;
  const renewals = () => sso.requests.filter((request) => request === 'POST /token refresh_token').length;

  it('get new keys for every turn, and the login is renewed in time', async () => {
    const { path, source, client, sessionId } = await connected();
    const before = renewals();
    const first = await turn(client, sessionId);
    expect(first).toEqual({ AWS_SESSION_TOKEN: sso.issued.at(-1) });
    expect(await turn(client, sessionId)).not.toEqual(first);
    expect(renewals() - before).toBe(0);
    // The token of the login works for an hour.
    api.clock.advance(3_600);
    expect(await turn(client, sessionId)).toEqual({ AWS_SESSION_TOKEN: sso.issued.at(-1) });
    expect(await turn(client, sessionId)).toEqual({ AWS_SESSION_TOKEN: sso.issued.at(-1) });
    expect(renewals() - before).toBe(1);

    sso.keySeconds = 7_200;
    expect(await turn(client, sessionId)).toBe(
      why(
        source,
        'keys of its permission set work for longer than the settings allow; shorten its session duration in AWS or raise the limit',
      ),
    );
    sso.keySeconds = 3_600;

    sso.signOutEverybody();
    const ended = why(source, 'its AWS sign-in has expired');
    expect(await turn(client, sessionId)).toBe(ended);
    expect((await done(member, 'GET', path)).signIn).toMatchObject({
      status: 'ended',
      problem: 'AWS ended the sign-in',
    });
    expect((await done(member, 'GET', path)).failure).toMatchObject({
      code: 'sign_in_required',
      problem: 'its AWS sign-in has expired',
      sessions: 1,
    });
    expect(await secretsLeft(source.id)).toBe(0);
    // A new login is all it takes.
    await signIn(member, path);
    expect((await done(member, 'GET', path)).failure).toBeNull();
    expect(await turn(client, sessionId)).toEqual({ AWS_SESSION_TOKEN: sso.issued.at(-1) });
  });

  it('say when a login ends that AWS does not renew', async () => {
    sso.renews = false;
    const { path, source, client, sessionId } = await connected();
    const shown = async () => {
      const answer = await ask<SessionSecretBindingList>(
        member,
        'GET',
        `/sessions/${sessionId}/secret-bindings`,
      );
      return answer.body.items.find((one) => one.source.id === source.id)?.source;
    };
    const endsAt = (await done(member, 'GET', path)).signIn?.endsAt;
    expect(endsAt).toBe(new Date(api.clock.now().getTime() + 3_600_000).toISOString());
    expect(await shown()).toMatchObject({
      problem: null,
      signIn: { status: 'signed_in', endsAt, own: true },
    });
    api.clock.advance(3_600);
    // Nobody had to ask AWS for that.
    expect(await shown()).toMatchObject({
      problem: { code: 'sign_in_required', reason: 'its AWS sign-in has expired', since: endsAt },
      signIn: { status: 'ended' },
    });
    expect((await done(member, 'GET', path)).signIn?.status).toBe('ended');
    expect(await turn(client, sessionId)).toBe(why(source, 'its AWS sign-in has expired'));
  });

  it('ask for another sign-in when AWS refuses to renew one, whatever it says', async () => {
    const { path, source, client, sessionId } = await connected();
    sso.refusal = 'invalid_request';
    api.clock.advance(3_600);
    expect(await turn(client, sessionId)).toBe(why(source, 'its AWS sign-in has expired'));
    expect((await done(member, 'GET', path)).signIn?.status).toBe('ended');
  });

  it('renew a login only once when many need it', async () => {
    const { path } = await connected();
    const before = renewals();
    api.clock.advance(3_600);
    const checks = await Promise.all(
      Array.from({ length: 5 }, () => done(member, 'POST', `${path}/validate`)),
    );
    expect(checks.map(({ validation }) => validation.problem)).toEqual([null, null, null, null, null]);
    expect(renewals() - before).toBe(1);
  });

  it('keep their login when AWS is away for a moment', async () => {
    const { path } = await connected();
    // Due to be renewed, and good for two more minutes.
    api.clock.advance(3_600 - 120);
    sso.down = true;
    expect((await done(member, 'POST', `${path}/validate`)).validation.problem).toBe(
      'AWS cannot answer at the moment',
    );
    sso.down = false;
    expect((await done(member, 'POST', `${path}/validate`)).validation.problem).toBeNull();
  });
});

it('shows no token to anybody, and stores none in the open', async () => {
  expect(sso.issued.length).toBeGreaterThan(20);
  const tables = await Promise.all(
    (['aws_sign_ins', 'secret_sources', 'audit_log', 'events', 'turns'] as const).map((table) =>
      api.db.owner.selectFrom(table).selectAll().execute(),
    ),
  );
  const written = answers.join('') + api.logs.join('') + JSON.stringify(tables);
  expect(sso.issued.filter((token) => written.includes(token))).toEqual([]);
});
