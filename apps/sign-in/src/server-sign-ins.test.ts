import { ServerSignInDone, ServerSignInStarted } from '@yoke/contracts';
import { OAuthMcpServer } from '@yoke/harness-adapters/testing/oauth-mcp';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildServer } from './server.ts';

const TOKEN = 'synthetic-sign-in-token';

let server: OAuthMcpServer;
let designs: { name: string; url: string };
let app: FastifyInstance;
let logs: string[];
let directory: string;

const build = (allowPrivate: boolean) =>
  buildServer({
    token: TOKEN,
    logger: { level: 'trace', stream: { write: (line: string) => logs.push(line) } },
    options: { directory, allowPrivate },
  });
beforeEach(async () => {
  logs = [];
  directory = await mkdtemp(join(tmpdir(), 'server-sign-in-test-'));
  server = new OAuthMcpServer();
  designs = { name: 'designs', url: await server.start() };
  app = build(true);
});
afterEach(async () => {
  await app.close();
  server.stop();
  expect(await readdir(directory)).toEqual([]);
  await rm(directory, { recursive: true });
});

async function ask(method: 'PUT' | 'POST' | 'DELETE', url: string, payload: object = {}, token = TOKEN) {
  const headers = { authorization: `Bearer ${token}` };
  const response = await app.inject({ method, url, headers, payload });
  return { status: response.statusCode, body: response.body === '' ? null : response.json<unknown>() };
}
async function start() {
  const path = `/server-sign-ins/${randomUUID()}`;
  const { status, body } = await ask('PUT', path, { harness: 'fake', server: designs });
  expect(status).toBe(200);
  return { path, returnAddress: await server.agree(ServerSignInStarted.parse(body).authorizationUrl) };
}

it('signs in, renews and lists tools, and keeps nothing', async () => {
  const { path, returnAddress } = await start();
  const done = await ask('POST', path, { returnAddress });
  const { credential } = ServerSignInDone.parse(done.body);
  expect(await ask('POST', path, { returnAddress })).toMatchObject({ body: { problem: 'expired' } });

  const wanted = { harness: 'fake', server: designs };
  expect(await ask('POST', '/server-tools', { ...wanted, credential })).toMatchObject({
    body: { tools: [{ name: 'stamp' }] },
  });
  expect(await ask('POST', '/server-tools', { ...wanted, credential: null })).toMatchObject({
    status: 422,
    body: { problem: 'refused' },
  });
  const renewed = await ask('POST', '/server-renewals', { ...wanted, credential });
  expect(ServerSignInDone.parse(renewed.body).credential).not.toBe(credential);
  expect(await ask('POST', '/server-renewals', { ...wanted, credential })).toMatchObject({
    status: 422,
    body: { problem: 'refused' },
  });
  const written = logs.join('');
  const code = new URL(returnAddress).searchParams.get('code') ?? '';
  expect(written).not.toContain(code);
  expect(written).not.toMatch(/(access|refresh)-[0-9a-f]{8}-/);
});

it('is only for the api, and refuses what it cannot do', async () => {
  for (const url of [`/server-sign-ins/${randomUUID()}`, '/server-renewals', '/server-tools']) {
    const method = url.includes('sign-ins') ? 'PUT' : 'POST';
    expect((await ask(method, url, {}, 'other')).status).toBe(401);
    expect((await ask(method, url, {})).status).toBe(400);
  }
  const other = { harness: 'antigravity', server: designs, credential: null };
  expect(await ask('POST', '/server-tools', other)).toMatchObject({ body: { problem: 'unavailable' } });
  const { path } = await start();
  // No address at all, and one that is not of this sign-in.
  expect((await ask('POST', path, { returnAddress: 'https://example.test/?code=x' })).status).toBe(400);
  const wrong = { returnAddress: 'http://localhost:39999/callback?code=x&state=y' };
  expect(await ask('POST', path, wrong)).toMatchObject({ status: 422, body: { problem: 'code_refused' } });
});

it('reaches no private address where the installation does not allow it', async () => {
  await app.close();
  app = build(false);
  const wanted = { harness: 'fake', server: designs, credential: null };
  expect(await ask('POST', '/server-tools', wanted)).toMatchObject({ body: { problem: 'unavailable' } });
  expect(server.log).toEqual([]);
});

it('introduces itself with the client that it is given, where a server registers nobody', async () => {
  const redirectAddress = 'http://localhost:28431/callback';
  const clientSecret = 'synthetic-client-secret-0123456789';
  server.application = { clientId: 'own-application', clientSecret, redirectAddress };
  const wanted = { harness: 'fake', server: designs };
  const path = `/server-sign-ins/${randomUUID()}`;
  expect(await ask('PUT', path, wanted)).toMatchObject({ status: 422, body: { problem: 'client_required' } });
  const client = { clientId: 'own-application', clientSecret, callbackPort: 28_431 };
  const started = await ask('PUT', path, { ...wanted, oauth: { client, scopes: [] } });
  const returnAddress = await server.agree(ServerSignInStarted.parse(started.body).authorizationUrl);
  const done = await ask('POST', path, { returnAddress });
  const { credential } = ServerSignInDone.parse(done.body);
  // Without being told the client again.
  const renewed = await ask('POST', '/server-renewals', { ...wanted, credential });
  expect(renewed.status).toBe(200);
  expect(logs.join('')).not.toContain(clientSecret);
});
