import type {
  ErrorEnvelope,
  HarnessAccountView,
  HarnessSignInStart,
  HarnessView,
  RefreshedLimits,
} from '@yoke/contracts';
import { HarnessSignInStep } from '@yoke/contracts';
import { GoogleStub } from '@yoke/harness-adapters/testing/google-stub';
import type { FastifyInstance } from 'fastify';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildServer } from '../../../sign-in/src/server.ts';
import { startTestApi, type TestApi, type TestBrowser } from '../testing/api.ts';
import { bootMachine, notifyMachine, RawRuntime } from '../testing/runtime.ts';

// The whole way: the api, the real sign-in service, and stand-ins for the vendor's program and for Google.

const ORG = '/api/v1/orgs/acme';
const SIGN_INS = `${ORG}/harness-sign-ins`;
const TOKEN = 'synthetic-sign-in-token';
const person = { email: 'person@example.test' };

let google: GoogleStub;
let service: FastifyInstance;
let api: TestApi;
let member: TestBrowser;
let other: TestBrowser;
let ended: string[];
const serviceLogs: string[] = [];
const answers: unknown[] = [];

beforeAll(async () => {
  google = await GoogleStub.start();
  service = buildServer({
    token: TOKEN,
    logger: { level: 'trace', stream: { write: (line: string) => serviceLogs.push(line) } },
    options: { commands: { antigravity: google.command }, onEnd: (_id, how) => ended.push(how) },
  });
  await service.listen({ host: '127.0.0.1', port: 0 });
  api = await startTestApi({
    env: {
      YOKE_ENABLED_HARNESSES: 'fake,antigravity',
      YOKE_SIGN_IN_URL: `http://127.0.0.1:${String((service.server.address() as AddressInfo).port)}`,
      YOKE_SIGN_IN_TOKEN: TOKEN,
    },
  });
  member = await api.browser('member@example.test');
  other = await api.browser('admin@example.test');
});
beforeEach(async () => {
  ended = [];
  await api.db.owner.updateTable('harness_accounts').set({ revoked_at: new Date() }).execute();
});
afterAll(async () => {
  await api.close();
  await service.close();
  await google.close();
});

async function ask<T = object>(browser: TestBrowser, method: string, path: string, body?: object) {
  const answer = await browser.call<T & ErrorEnvelope>(method, path, body);
  answers.push(answer.body);
  return answer;
}
async function start(input: object = { harness: 'antigravity', label: 'Mine' }, browser = member) {
  const { status, body } = await ask<HarnessSignInStart>(browser, 'POST', SIGN_INS, input);
  expect(status, JSON.stringify(body)).toBe(200);
  return { path: `${SIGN_INS}/${body.id}`, url: body.authorizationUrl };
}
async function finish({ path, url }: { path: string; url: string }, who = person) {
  const { status, body } = await ask(member, 'POST', path, { code: google.signIn(url, who) });
  expect(status, JSON.stringify(body)).toBe(200);
  const step = HarnessSignInStep.parse(body);
  if (step.step !== 'done') throw new Error('not done');
  return step;
}
const reasonOf = ({ body }: { body: ErrorEnvelope }) => [body.error.code, body.error.details?.['reason']];
const waiting = async () => (await api.db.owner.selectFrom('harness_sign_ins').select('id').execute()).length;
const accounts = async () =>
  (await ask<{ items: HarnessAccountView[] }>(member, 'GET', `${ORG}/harness-accounts`)).body.items;

describe('signing in to a harness', () => {
  it('makes a personal account that a turn gets the login of', async () => {
    const { items } = (await ask<{ items: HarnessView[] }>(member, 'GET', `${ORG}/harnesses`)).body;
    expect(items.filter(({ signIn }) => signIn).map(({ kind }) => kind)).toEqual(['antigravity']);

    const { email, account } = await finish(await start());
    expect(email).toBe(person.email);
    expect(account).toMatchObject({
      harness: 'antigravity',
      mode: 'subscription_stored',
      label: 'Mine',
      scope: 'personal',
      status: 'active',
    });
    expect(await waiting()).toBe(0);
    expect(ended).toEqual(['done']);
    expect((await api.audit()).at(-1)).toMatchObject({
      action: 'harness_account.create',
      detail: { via: 'sign_in' },
    });

    const session = await api.createSession(member, { harness: 'antigravity' });
    expect(session.harnessAccountId).toBe(account.id);
    await api.post(member, session.id, 'hello');
    const { token, machine } = await bootMachine(api, session.id);
    const runtime = await RawRuntime.connect(api, token);
    try {
      await notifyMachine(api, machine);
      const turn = await runtime.next('turn.start');
      expect(JSON.parse(turn.secretEnv['YOKE_AGY_TOKEN'] ?? '')).toMatchObject({
        id_token_email: person.email,
      });
    } finally {
      runtime.drop();
    }
  });

  it('asks for the plan when there are several', async () => {
    const { path, url } = await start();
    const code = google.signIn(url, { ...person, plans: ['One', 'Two'] });
    const asked = await ask(member, 'POST', path, { code });
    expect(asked.body).toEqual({ step: 'choose_plan', email: person.email, plans: ['One', 'Two'] });
    expect((await ask(member, 'POST', path, { plan: 1 })).body).toMatchObject({ step: 'done' });
  });

  it('gives an account a new login, but only of the same person', async () => {
    const { account } = await finish(await start());
    // The vendor refused the old login a moment ago, when somebody opened the limits.
    await api.db.owner
      .insertInto('harness_account_limits')
      .values((eb) => ({
        organization_id: eb
          .selectFrom('harness_accounts')
          .select('organization_id')
          .where('id', '=', account.id),
        ...{ account_id: account.id, windows: '[]', hit: null },
        ...{ asked_at: api.clock.now(), ask_failure: 'login_refused' },
      }))
      .execute();
    const again = await finish(await start({ accountId: account.id }));
    expect(again.account).toMatchObject({ id: account.id, credential: { version: 2 } });
    const limits = await api.db.owner
      .selectFrom('harness_account_limits')
      .select(['asked_at', 'ask_failure'])
      .where('account_id', '=', account.id)
      .executeTakeFirstOrThrow();
    expect(limits).toEqual({ asked_at: null, ask_failure: null });

    const { path, url } = await start({ accountId: account.id });
    const code = google.signIn(url, { email: 'somebody@example.test' });
    const refused = await ask(member, 'POST', path, { code });
    expect(refused.status).toBe(422);
    expect(reasonOf(refused)).toEqual(['harness_sign_in_failed', 'wrong_account']);
    expect((await accounts())[0]?.credential.version).toBe(2);
    expect(await waiting()).toBe(0);
  });

  it('says what went wrong, and has to be started again', async () => {
    const { path } = await start();
    const refused = await ask(member, 'POST', path, { code: 'wrong' });
    expect(reasonOf(refused)).toEqual(['harness_sign_in_failed', 'code_refused']);
    expect((await ask(member, 'POST', path, { code: 'wrong' })).status).toBe(404);

    const { path: second, url } = await start();
    const code = google.signIn(url, { ...person, refusal: 'Not available in your country.' });
    const answer = await ask(member, 'POST', second, { code });
    expect(answer.body.error.message).toBe('Not available in your country.');
    expect(ended).toEqual(['code_refused', 'refused']);
    expect([await waiting(), await accounts()]).toEqual([0, []]);
  });

  it('is cancelled by its person, by another start, and by time', async () => {
    const first = await start();
    await start();
    expect(ended).toEqual(['cancelled']);
    expect((await ask(member, 'POST', first.path, { code: 'late' })).status).toBe(404);
    const last = await start();
    expect((await ask(member, 'DELETE', last.path)).status).toBe(204);
    expect((await ask(member, 'DELETE', last.path)).status).toBe(404);
    expect(ended).toEqual(['cancelled', 'cancelled', 'cancelled']);

    const late = await start();
    api.clock.advance(16 * 60);
    const answer = await ask(member, 'POST', late.path, { code: google.signIn(late.url, person) });
    expect(reasonOf(answer)).toEqual(['harness_sign_in_failed', 'expired']);
    expect(await accounts()).toEqual([]);
  });

  it('belongs to one person and one organization', async () => {
    const { path, url } = await start();
    const code = google.signIn(url, person);
    expect((await ask(other, 'POST', path, { code })).status).toBe(404);
    expect((await ask(other, 'DELETE', path)).status).toBe(404);
    const elsewhere = path.replace('/orgs/acme/', '/orgs/globex/');
    expect((await ask(member, 'POST', elsewhere, { code })).status).toBe(404);
    const { account } = await finish({ path, url });
    // Not even an admin signs in for somebody else.
    expect((await ask(other, 'POST', SIGN_INS, { accountId: account.id })).status).toBe(404);
    const viewer = await api.browser('viewer@example.test');
    expect((await ask(viewer, 'POST', SIGN_INS, { harness: 'antigravity', label: 'x' })).status).toBe(403);
  });

  it('refuses at once what could not end well', async () => {
    await finish(await start());
    const taken = await ask(member, 'POST', SIGN_INS, { harness: 'antigravity', label: 'Mine' });
    expect(taken.body.error.code).toBe('conflict');
    const none = await ask(member, 'POST', SIGN_INS, { harness: 'codex', label: 'x' });
    expect(reasonOf(none)).toEqual(['harness_sign_in_failed', 'unavailable']);
    expect(await waiting()).toBe(0);
  });

  it('is gone with the account', async () => {
    const { account } = await finish(await start());
    const path = `${ORG}/harness-accounts/${account.id}`;
    expect((await ask(member, 'DELETE', path)).body).toMatchObject({ status: 'revoked' });
    expect((await ask(member, 'POST', SIGN_INS, { accountId: account.id })).status).toBe(404);
    const { ciphertext } = await api.db.owner
      .selectFrom('harness_accounts as a')
      .innerJoin('secrets as s', 's.id', 'a.secret_id')
      .select('s.ciphertext')
      .where('a.id', '=', account.id)
      .executeTakeFirstOrThrow();
    expect(ciphertext).toHaveLength(0);
  });

  it('reads the limits of the plan with the login, by the program of the vendor', async () => {
    const { account } = await finish(await start());
    const path = `${ORG}/harness-accounts/${account.id}/limits/refresh`;
    const refresh = async () => (await ask<RefreshedLimits>(member, 'POST', path, {})).body;
    google.left = 0.75;
    expect(await refresh()).toMatchObject({
      outcome: 'live',
      limits: { source: 'live', windows: [{ id: 'gemini-weekly', minutes: 10_080, usedPercent: 25 }] },
    });
    // Once a minute at most.
    google.left = 0.5;
    expect(await refresh()).toMatchObject({ outcome: 'live', limits: { windows: [{ usedPercent: 25 }] } });
    api.clock.advance(60);
    expect(await refresh()).toMatchObject({ outcome: 'live', limits: { windows: [{ usedPercent: 50 }] } });
    google.forgetTokens();
    api.clock.advance(60);
    expect(await refresh()).toMatchObject({
      ...{ outcome: 'unavailable', limits: { windows: [{ usedPercent: 50 }] } },
    });
    expect((await ask(other, 'POST', path, {})).status).toBe(404);
  });

  it('leaves nothing of a login in answers, logs and the audit log', async () => {
    const seen = JSON.stringify([answers, api.logs, serviceLogs, await api.audit()]);
    expect(google.issued.length).toBeGreaterThan(10);
    for (const secret of [...google.issued, TOKEN]) expect(seen).not.toContain(secret);
  });
});

it('is not offered without the service, or where stored subscriptions are off', async () => {
  const input = { harness: 'antigravity', label: 'x' };
  const plain = await startTestApi({ replicaOf: api });
  const off = await startTestApi({
    replicaOf: api,
    env: {
      YOKE_SIGN_IN_URL: 'http://127.0.0.1:9',
      YOKE_SIGN_IN_TOKEN: TOKEN,
      YOKE_ALLOW_STORED_SUBSCRIPTIONS: 'false',
    },
  });
  const down = await startTestApi({
    replicaOf: api,
    env: { YOKE_SIGN_IN_URL: 'http://127.0.0.1:9', YOKE_SIGN_IN_TOKEN: TOKEN },
  });
  try {
    const at = async (target: TestApi) =>
      reasonOf(await ask(await target.browser('member@example.test'), 'POST', SIGN_INS, input));
    expect(await at(plain)).toEqual(['harness_sign_in_failed', 'unavailable']);
    expect(await at(off)).toEqual(['auth_mode_not_allowed', undefined]);
    expect(await at(down)).toEqual(['harness_sign_in_failed', 'unavailable']);
    expect(await waiting()).toBe(0);
  } finally {
    for (const one of [plain, off, down]) await one.close();
  }
});
