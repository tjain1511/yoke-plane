import { SignInServiceStarted, SignInServiceStep } from '@yoke/contracts';
import { GoogleStub } from '@yoke/harness-adapters/testing/google-stub';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from './config.ts';
import { buildServer } from './server.ts';

const TOKEN = 'synthetic-sign-in-token';
const person = { email: 'person@example.test' };

let google: GoogleStub;
let app: FastifyInstance;
let logs: string[];
let ended: string[];
let directory: string;

const build = (waitsMs?: number) =>
  buildServer({
    token: TOKEN,
    logger: { level: 'trace', stream: { write: (line: string) => logs.push(line) } },
    options: {
      directory,
      commands: { antigravity: google.command },
      onEnd: (_id, how) => ended.push(how),
      ...(waitsMs !== undefined && { waitsMs }),
    },
  });

beforeEach(async () => {
  logs = [];
  ended = [];
  directory = await mkdtemp(join(tmpdir(), 'sign-in-test-'));
  google = await GoogleStub.start();
  app = build();
});
afterEach(async () => {
  await app.close();
  await google.close();
  expect(await readdir(directory)).toEqual([]);
  await rm(directory, { recursive: true });
});

async function ask(method: 'PUT' | 'POST' | 'DELETE', id: string, body?: object, token = TOKEN) {
  const response = await app.inject({
    method,
    url: `/sign-ins/${id}`,
    headers: { authorization: `Bearer ${token}` },
    ...(body && { payload: body }),
  });
  const answer: unknown = response.body === '' ? null : response.json();
  return { status: response.statusCode, body: answer };
}
async function start() {
  const id = randomUUID();
  const { status, body } = await ask('PUT', id, { harness: 'antigravity' });
  expect(status).toBe(200);
  return { id, url: SignInServiceStarted.parse(body).authorizationUrl };
}

describe('the sign-in service', () => {
  it('returns the login once and keeps nothing', async () => {
    const { id, url } = await start();
    const { body } = await ask('POST', id, { code: google.signIn(url, person) });
    expect(body).toMatchObject({ step: 'done', email: person.email });
    expect(ended).toEqual(['done']);
    expect(await readdir(directory)).toEqual([]);
    expect(await ask('POST', id, { code: 'again' })).toMatchObject({
      status: 422,
      body: { problem: 'expired' },
    });
    for (const secret of [...google.issued, TOKEN]) expect(logs.join('')).not.toContain(secret);
  });

  it('is only for the api', async () => {
    const { id } = await start();
    for (const token of ['', 'synthetic-sign-in-tokem']) {
      for (const method of ['PUT', 'POST', 'DELETE'] as const) {
        expect((await ask(method, id, {}, token)).status).toBe(401);
      }
    }
    expect((await app.inject('/healthz')).statusCode).toBe(200);
  });

  it('ends one that is cancelled, that failed, and that nobody finished', async () => {
    const cancelled = await start();
    expect((await ask('DELETE', cancelled.id)).status).toBe(204);
    expect((await ask('DELETE', cancelled.id)).status).toBe(204);
    const wrong = await start();
    expect(await ask('POST', wrong.id, { code: 'wrong' })).toMatchObject({
      status: 422,
      body: { problem: 'code_refused' },
    });
    expect(ended).toEqual(['cancelled', 'code_refused']);

    await app.close();
    app = build(300);
    const late = await start();
    await expect.poll(() => ended.at(-1)).toBe('expired');
    expect(await ask('POST', late.id, { code: 'late' })).toMatchObject({ body: { problem: 'expired' } });
  });

  it('gives time for each answer, also for the plan', async () => {
    const started = Date.now();
    const id = randomUUID();
    const { body } = await ask('PUT', id, { harness: 'antigravity' });
    const { expiresAt } = SignInServiceStarted.parse(body);
    // The program itself gives up after five.
    expect(Date.parse(expiresAt) - started).toBeLessThan(5 * 60_000);
    await ask('DELETE', id);

    await app.close();
    app = build(1_500);
    const slow = await start();
    const code = google.signIn(slow.url, { email: 'person@example.test', plans: ['One', 'Two'] });
    expect((await ask('POST', slow.id, { code })).body).toMatchObject({ step: 'choose_plan' });
    await expect.poll(() => ended.at(-1), { timeout: 5_000 }).toBe('expired');
  });

  it('refuses what it cannot do', async () => {
    const other = await ask('PUT', randomUUID(), { harness: 'codex' });
    expect(other).toMatchObject({ status: 422, body: { problem: 'unavailable' } });
    expect((await ask('PUT', randomUUID(), {})).status).toBe(400);
    expect((await ask('PUT', 'no-id', { harness: 'antigravity' })).status).toBe(400);
    const { id } = await start();
    expect((await ask('PUT', id, { harness: 'antigravity' })).body).toMatchObject({ problem: 'failed' });
    expect((await ask('POST', id, { code: 'two words' })).status).toBe(400);
    // None of that ended the one that waits.
    expect(ended).toEqual([]);
  });

  it('reads the limits of a plan with the login that it is given, and keeps nothing', async () => {
    const { id, url } = await start();
    const { body } = await ask('POST', id, { code: google.signIn(url, person) });
    const login = SignInServiceStep.parse(body);
    if (login.step !== 'done') throw new Error('not done');
    google.left = 0.25;
    const read = (payload: object, token = TOKEN) =>
      app.inject({ method: 'POST', url: '/limits', headers: { authorization: `Bearer ${token}` }, payload });
    const answer = await read({ harness: 'antigravity', login: login.credential });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({
      plan: null,
      windows: [
        {
          ...{ id: 'gemini-weekly', scope: null, minutes: 10_080, usedPercent: 75 },
          resetsAt: '2027-01-04T12:53:04.000Z',
        },
      ],
    });
    expect(await readdir(directory)).toEqual([]);

    expect((await read({ harness: 'antigravity', login: login.credential }, 'other')).statusCode).toBe(401);
    expect((await read({ harness: 'antigravity' })).statusCode).toBe(400);
    const file = (token: object) => ({ harness: 'antigravity', login: JSON.stringify({ token }) });
    const unknown = { access_token: 'synthetic-unknown', refresh_token: 'synthetic-unknown' };
    for (const [payload, limits] of [
      [file(unknown), 'unavailable'],
      [file({ access_token: 'synthetic-unknown' }), 'login_refused'],
      [{ harness: 'claude-code', login: 'synthetic-unknown' }, 'unavailable'],
    ] as const) {
      const refused = await read(payload);
      expect([refused.statusCode, refused.json()]).toEqual([422, { limits }]);
    }
    expect(await readdir(directory)).toEqual([]);
    for (const secret of [...google.issued, 'synthetic-unknown']) expect(logs.join('')).not.toContain(secret);
  });

  it('needs a token of its own', () => {
    expect(() => loadConfig({})).toThrow(/YOKE_SIGN_IN_TOKEN/);
    expect(loadConfig({ YOKE_SIGN_IN_TOKEN: TOKEN }).PORT).toBe(8082);
  });
});
