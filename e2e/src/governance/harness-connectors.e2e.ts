import {
  AccessOpened,
  ConnectorDetail,
  ConnectorHarnessSignInStart,
  KeptMachineSignIn,
  MachineSignIns,
} from '@yoke/contracts';
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { PROMPT, until } from '../support/settings.ts';
import { watchTerminal } from '../support/terminal.ts';

// These change what applies to everybody, so nothing else runs at the same time.

const ADDRESS = 'http://oauth-mcp:8719/mcp';
const ISSUER = 'http://oauth-mcp:8719/as';
const CONTROL = 'http://oauth-mcp:8720';
const SETTING = 'connector.allowHarness';
/** Nothing listens there, as on the computer of a person. */
const RETURN_ADDRESS = 'http://localhost:39999/callback';

let admin: Browser;
let member: Browser;
const change = async (entry: object) => {
  const body = { scope: 'organization', changes: [{ key: SETTING, ...entry }] };
  expect(await admin.refusal(`${ORG}/settings`, { method: 'PUT', body })).toBe('ok');
};
beforeAll(async () => {
  [admin, member] = await Promise.all([Browser.signIn('admin'), Browser.signIn('member')]);
  await change({ value: true });
});
afterAll(() => change({ clear: true }));

/** What the browser of a person shows in the end, when they have signed in there. */
async function signInAt(authorizationUrl: string, login: string): Promise<string> {
  const response = await fetch(`${authorizationUrl}&login=${login}`, { redirect: 'manual' });
  return response.headers.get('location') ?? '';
}
const stamp = (name: string, marker: string) => `/tool ${name} whoami_marker {"marker":"${marker}"}`;
async function result(conversation: Conversation, turnId: string): Promise<string> {
  await conversation.answer(turnId);
  const ofTurn = (event: { turnId?: string | null }) => event.turnId === turnId;
  const { ok, text, error } = await conversation.stream.next('tool.completed', PROMPT, ofTurn);
  return ok ? (text ?? '') : `failed: ${error ?? text ?? ''}`;
}

it('is signed in to once, for all sessions of the person, until they sign out', async () => {
  const { id } = await admin.post(`${ORG}/connectors`, ConnectorDetail, {
    ...{ name: 'sketches', displayName: 'Sketches', scope: 'organization', transport: 'http' },
    ...{ url: ADDRESS, auth: 'oauth', harnesses: ['fake'] },
  });
  const path = `${ORG}/connectors/${id}`;
  const started = await member.post(`${path}/harness-sign-ins`, ConnectorHarnessSignInStart, {
    harness: 'fake',
  });
  const returnAddress = await signInAt(started.authorizationUrl, 'ada');
  const signedIn = await member.post(`${path}/harness-sign-ins/${started.id}`, ConnectorDetail, {
    returnAddress,
  });
  expect(signedIn).toMatchObject({
    needsCredential: false,
    harnesses: [{ harness: 'fake', status: 'signed_in' }],
  });
  expect(signedIn.tools.map(({ name }) => name)).toContain('whoami_marker');

  const choice = { connectorIds: [id], permissionMode: 'auto' as const };
  const [a, b] = await Promise.all([
    Conversation.start(member, stamp('sketches', 'a1'), choice),
    Conversation.start(member, stamp('sketches', 'b1'), choice),
  ]);
  for (const [conversation, marker] of [
    [a, 'a1'],
    [b, 'b1'],
  ] as const) {
    const turnId = await conversation.firstTurn();
    const question = await conversation.approval(turnId);
    expect(question).toMatchObject({ connector: 'sketches', tool: 'whoami_marker' });
    expect(await conversation.decide(question, 'allow', member, 'session')).toBe('ok');
    expect(await result(conversation, turnId)).toBe(`ada:${marker}`);
  }

  // The access of both is over at once. It is renewed in one place, so no refresh token comes back.
  const before = (await (await fetch(CONTROL)).json()) as { counts: { reuses: number } };
  await fetch(`${CONTROL}/expire`);
  const turns = await Promise.all([a.send(stamp('sketches', 'a2')), b.send(stamp('sketches', 'b2'))]);
  expect(await Promise.all([result(a, turns[0]), result(b, turns[1])])).toEqual(['ada:a2', 'ada:b2']);
  const after = (await (await fetch(CONTROL)).json()) as typeof before;
  expect(after.counts.reuses).toBe(before.counts.reuses);

  const { status } = await member.call(`${path}/harnesses/fake/sign-in`, { method: 'DELETE' });
  expect(status).toBe(200);
  expect(await result(a, await a.send(stamp('sketches', 'a3')))).not.toBe('ada:a3');
  const said = a.stream.all('resource.changed').at(-1);
  expect(said).toMatchObject({ problem: { code: 'sign_in_required' } });
});

it('can be made by hand in a terminal, and kept', async () => {
  const conversation = await Conversation.start(member, 'hello');
  await conversation.answer(await conversation.firstTurn());

  // What the program of a harness does when a person signs in with it in a terminal.
  const post = async (path: string, body: string | URLSearchParams) => {
    const headers = typeof body === 'string' ? { 'content-type': 'application/json' } : undefined;
    const response = await fetch(`${ISSUER}${path}`, { method: 'POST', body, ...(headers && { headers }) });
    return (await response.json()) as Record<string, string>;
  };
  const registration = { redirect_uris: [RETURN_ADDRESS], token_endpoint_auth_method: 'none' };
  const { client_id: clientId = '' } = await post('/register', JSON.stringify(registration));
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    ...{ response_type: 'code', client_id: clientId, redirect_uri: RETURN_ADDRESS, resource: ADDRESS },
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  const back = new URL(await signInAt(`${ISSUER}/authorize?${query.toString()}`, 'bea'));
  const tokens = await post(
    '/token',
    new URLSearchParams({
      ...{ grant_type: 'authorization_code', code: back.searchParams.get('code') ?? '' },
      ...{ client_id: clientId, redirect_uri: RETURN_ADDRESS, resource: ADDRESS, code_verifier: verifier },
    }),
  );
  const definition = JSON.stringify({ type: 'http', url: ADDRESS, headers: {} });
  const key = `by-hand|${createHash('sha256').update(definition).digest('hex').slice(0, 16)}`;
  const entry = {
    ...{ serverName: 'by-hand', serverUrl: ADDRESS, clientId, issuer: ISSUER },
    ...{ accessToken: tokens['access_token'], refreshToken: tokens['refresh_token'] },
    ...{ expiresAt: Date.now() + 3_600_000, tokenEndpoint: `${ISSUER}/token` },
  };
  const file = Buffer.from(JSON.stringify({ mcpOAuth: { [key]: entry } })).toString('base64');

  const opened = await member.post(`${conversation.path}/access`, AccessOpened, { kind: 'terminal' });
  const { seen, type } = watchTerminal(member, opened);
  await until('the shell', PROMPT, () => seen.frames.some((frame) => frame.type === 'ready'));
  type(`echo ${file} | base64 -d > "$FAKE_CONFIG_DIR/.credentials.json"; echo "written-$((40 + 2))"\r`);
  await until('the file', PROMPT, () => seen.text.includes('written-42'));

  const signIns = `${conversation.path}/machine-sign-ins`;
  const wanted = { name: 'by-hand', url: ADDRESS, place: 'harness' };
  expect(await member.get(signIns, MachineSignIns)).toEqual({ items: [{ ...wanted, problem: null }] });
  const { connectorId } = await member.post(signIns, KeptMachineSignIn, wanted);

  const connector = await member.get(`${ORG}/connectors/${connectorId}`, ConnectorDetail);
  const fresh = await Conversation.start(member, stamp(connector.name, 'f1'), {
    ...{ connectorIds: [connectorId], permissionMode: 'auto' as const },
  });
  const turnId = await fresh.firstTurn();
  expect(await fresh.decide(await fresh.approval(turnId), 'allow')).toBe('ok');
  expect(await result(fresh, turnId)).toBe('bea:f1');
});
