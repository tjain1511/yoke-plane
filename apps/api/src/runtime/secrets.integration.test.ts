import { createHash, createPublicKey, type JsonWebKey, randomUUID, verify } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  SecretBindingView,
  SecretSourceView,
  SessionSecretBindingList,
  StoredSessionEvent,
} from '@yoke/contracts';
import { type FakeSts, startFakeSts } from '@yoke/testing/sts';
import { testVault } from '@yoke/testing/vault';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import {
  bootMachine,
  currentMachine,
  moveMachine,
  notifyMachine,
  RawRuntime,
  startRuntime,
} from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
/** Every value that a source gives in these tests contains this. */
const MARK = 'synthetic-dynamic-value';

let api: TestApi;
let sts: FakeSts;
let admin: TestBrowser;
let member: TestBrowser;
const cleanups: (() => unknown)[] = [];
beforeAll(async () => {
  sts = await startFakeSts();
  api = await startTestApi({ env: { YOKE_STS_ENDPOINT: sts.url } });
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
});

const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 8);

async function ask<T>(browser: TestBrowser, method: string, path: string, body?: object): Promise<T> {
  const answer = await browser.call<T>(method, `${ORG}${path}`, body);
  if (answer.status >= 400) throw new Error(`${method} ${path}: ${JSON.stringify(answer)}`);
  return answer.body;
}

/** A source and a binding that ends with the test. */
async function bind(
  { config, credential }: { config: object; credential?: object },
  delivery: object,
  extra: object = { mode: 'always' },
) {
  const source = await ask<SecretSourceView>(admin, 'POST', '/secret-sources', {
    name: `source-${randomUUID().slice(0, 8)}`,
    config,
    ...(credential && { credential }),
  });
  const binding = await ask<SecretBindingView>(admin, 'POST', '/secret-bindings', {
    sourceId: source.id,
    delivery,
    ...extra,
  });
  cleanups.push(() => admin.call('DELETE', `${ORG}/secret-sources/${source.id}`));
  return { source, binding };
}
const environment = (variables: Record<string, string>) => ({ type: 'environment', variables });
const fixed = (value: string) => ({ config: { kind: 'static' }, credential: { value } });
const change = (sourceId: string, input: object) =>
  ask(admin, 'PUT', `/secret-sources/${sourceId}/configuration`, input);

/** A session with a running machine and the real runtime in it. */
async function running(input: object = {}) {
  const session = await api.createSession(member, input);
  const { token, machine } = await bootMachine(api, session.id);
  const client = await startRuntime(api, token);
  cleanups.push(client.stop);
  await until(async () => (await currentMachine(api, session.id)).status === 'running', 'machine to run');
  return { sessionId: session.id, machine, client };
}
async function runningRaw() {
  const session = await api.createSession(member);
  const { token } = await bootMachine(api, session.id);
  const client = await RawRuntime.connect(api, token);
  cleanups.push(() => {
    client.drop();
  });
  const { resumeToken } = await client.next('welcome');
  return { sessionId: session.id, client, resumeToken };
}

async function send(sessionId: string, body: string): Promise<string> {
  const { turnId } = await api.post(member, sessionId, body);
  await notifyMachine(api, await currentMachine(api, sessionId));
  return turnId;
}
async function eventsOf(turnId: string) {
  return api.db.owner
    .selectFrom('events')
    .select(['type', 'payload'])
    .where('turn_id', '=', turnId)
    .orderBy('seq')
    .execute();
}
/** One entry for each step of the script, in full or as far as it got. */
const said = async (turnId: string): Promise<string[]> =>
  (await eventsOf(turnId))
    .flatMap(({ type, payload }) => (type === 'message.delta' ? (payload as { text: string }).text : []))
    .join('')
    .split('\n\n');
const ended = (turnId: string) =>
  until(async () => {
    const turn = await api.db.owner
      .selectFrom('turns')
      .select(['status', 'error', 'generation'])
      .where('id', '=', turnId)
      .executeTakeFirstOrThrow();
    return ['completed', 'failed'].includes(turn.status) && turn;
  }, 'the turn to end');
/** What the harness said, or why the turn failed. */
async function run(sessionId: string, body: string): Promise<string[]> {
  const turnId = await send(sessionId, body);
  const { status, error } = await ended(turnId);
  if (status === 'failed') return [`failed: ${String(error)}`];
  return said(turnId);
}
const sleepAndWake = async (sessionId: string) => {
  await moveMachine(api, await currentMachine(api, sessionId), ['idle_deadline', 'paused', 'wake']);
};
const resolutions = async (sourceId: string) =>
  (
    await api.db.owner
      .selectFrom('audit_log')
      .select(['outcome', 'detail'])
      .where('action', '=', 'secret_source.resolve')
      .where('target_id', '=', sourceId)
      .orderBy('id')
      .execute()
  )
    // The rest of the machine gets them too, in its own time.
    .filter(({ detail }) => detail['purpose'] !== 'machine')
    .map(({ outcome, detail }) => `${outcome} ${String(detail['purpose'])}`);

/** What the conversation says about connections, in order: why one is missing, or that it is back. */
const news = async (sessionId: string): Promise<string[]> =>
  (
    await api.db.owner
      .selectFrom('events')
      .select('payload')
      .where('session_id', '=', sessionId)
      .where('type', '=', 'resource.changed')
      .orderBy('seq')
      .execute()
  ).map(({ payload }) => {
    const { resource, problem } = payload as Extract<StoredSessionEvent, { type: 'resource.changed' }>;
    return `${resource.name}: ${problem ? `${problem.code}, ${problem.reason}` : 'back'}`;
  });
const require = (sourceId: string, required = true) =>
  ask<SecretSourceView>(admin, 'PATCH', `/secret-sources/${sourceId}`, { required });
const settle = (...changes: object[]) => ask(admin, 'PUT', '/settings', { scope: 'organization', changes });

const vault = testVault();

describe('values from secret sources', () => {
  it('are in the environment of the turn, and nowhere else', async () => {
    const value = `${MARK} "quoted" ${randomUUID()}`;
    const { source } = await bind(fixed(value), environment({ APP_TOKEN: 'value', APP_SAME: 'value' }));
    const { sessionId, client } = await running();
    const turnId = await send(
      sessionId,
      '/fingerprint APP_TOKEN\n/env APP_SAME\n/env APP_OTHER\n/remember a=b',
    );
    expect((await ended(turnId)).status).toBe('completed');
    expect((await said(turnId)).slice(0, 3)).toEqual([fingerprint(value), 'set', 'unset']);

    const files = await readdir(client.workdir, { recursive: true, withFileTypes: true });
    const contents = await Promise.all(
      files.filter((file) => file.isFile()).map((file) => readFile(join(file.parentPath, file.name), 'utf8')),
    );
    expect(contents.join('')).toContain('"a":"b"');
    const audit = JSON.stringify(await api.audit());
    expect(audit).toContain('secret_source.resolve');
    for (const [where, text] of Object.entries({
      events: JSON.stringify(await eventsOf(turnId)),
      answers: (await said(turnId)).join(),
      disk: contents.join('\n'),
      audit,
      api: api.logs.join(''),
      runtime: client.logs.join(''),
    })) {
      expect(text.includes(MARK), where).toBe(false);
    }
    expect(await resolutions(source.id)).toEqual(['ok turn']);
  });

  it('are new for a machine that slept', async () => {
    const [before, after] = [`${MARK}-before`, `${MARK}-after`];
    const { source } = await bind(fixed(before), environment({ APP_TOKEN: 'value' }));
    const { sessionId, machine } = await running();
    expect(await run(sessionId, '/fingerprint APP_TOKEN')).toEqual([fingerprint(before)]);

    await moveMachine(api, await currentMachine(api, sessionId), ['idle_deadline', 'paused']);
    await change(source.id, fixed(after));
    await moveMachine(api, await currentMachine(api, sessionId), ['wake']);
    // The test clock stands still, so nothing here is new because time passed.
    expect(await run(sessionId, '/fingerprint APP_TOKEN')).toEqual([fingerprint(after)]);
    expect((await currentMachine(api, sessionId)).id).toBe(machine.id);
  });

  it('come and go with their binding, from the next turn on the same machine', async () => {
    const { sessionId, machine } = await running();
    expect(await run(sessionId, '/env APP_TOKEN\n/env YOKE_CREDENTIALS_URL')).toEqual(['unset', 'unset']);
    const offer = { mode: 'optional' };
    const { binding } = await bind(fixed(`${MARK}-late`), environment({ APP_TOKEN: 'value' }), offer);
    expect(await run(sessionId, '/env APP_TOKEN')).toEqual(['unset']);
    const choose = (bindingIds: string[]) =>
      ask(member, 'PUT', `/sessions/${sessionId}/secret-bindings`, { bindingIds });
    await choose([binding.id]);
    expect(await run(sessionId, '/fingerprint APP_TOKEN')).toEqual([fingerprint(`${MARK}-late`)]);
    await choose([]);
    expect(await run(sessionId, '/env APP_TOKEN')).toEqual(['unset']);
    expect((await currentMachine(api, sessionId)).id).toBe(machine.id);
  });

  it('prefer what the session chose to what its project gets, and that to the organization', async () => {
    const variables = environment({ APP_TOKEN: 'value' });
    await bind(fixed(`${MARK}-organization`), variables);
    const { sessionId } = await running();
    expect(await run(sessionId, '/fingerprint APP_TOKEN')).toEqual([fingerprint(`${MARK}-organization`)]);
    await bind(fixed(`${MARK}-project`), variables, { mode: 'always', projectId: api.acme.projectId });
    expect(await run(sessionId, '/fingerprint APP_TOKEN')).toEqual([fingerprint(`${MARK}-project`)]);
    const { binding } = await bind(fixed(`${MARK}-chosen`), variables, { mode: 'optional' });
    const other = await running({ secretBindingIds: [binding.id] });
    expect(await run(other.sessionId, '/fingerprint APP_TOKEN')).toEqual([fingerprint(`${MARK}-chosen`)]);
    expect(await run(sessionId, '/fingerprint APP_TOKEN')).toEqual([fingerprint(`${MARK}-project`)]);
  });

  it('give a personal value only to sessions of its owner, until the settings end it', async () => {
    const name = `source-${randomUUID().slice(0, 8)}`;
    const source = await ask<SecretSourceView>(member, 'POST', '/secret-sources', {
      name,
      scope: 'personal',
      ...fixed(`${MARK}-personal`),
    });
    cleanups.push(() => member.call('DELETE', `${ORG}/secret-sources/${source.id}`));
    const delivery = environment({ APP_TOKEN: 'value' });
    await ask(member, 'POST', '/secret-bindings', { sourceId: source.id, mode: 'always', delivery });
    const { sessionId } = await running();
    expect(await run(sessionId, '/fingerprint APP_TOKEN')).toEqual([fingerprint(`${MARK}-personal`)]);
    // What administrators give comes first.
    const { source: shared } = await bind(fixed(`${MARK}-organization`), delivery);
    expect(await run(sessionId, '/fingerprint APP_TOKEN')).toEqual([fingerprint(`${MARK}-organization`)]);
    await ask(admin, 'DELETE', `/secret-sources/${shared.id}`);
    const allow = (change: object) =>
      ask(admin, 'PUT', '/settings', {
        scope: 'organization',
        changes: [{ key: 'connections.allowPersonal', ...change }],
      });
    cleanups.push(() => allow({ clear: true }));
    await allow({ value: false });
    expect(await run(sessionId, '/env APP_TOKEN')).toEqual(['unset']);
    expect(await news(sessionId)).toEqual([
      `${name}: not_allowed, the settings do not allow personal connections`,
    ]);
    await ask(member, 'PATCH', `/secret-sources/${source.id}`, { required: true });
    expect(await run(sessionId, 'hello')).toEqual([
      `failed: The connection "${name}" cannot be used: the settings do not allow personal connections.`,
    ]);
  });

  it('are missing when their source has none, and nothing else is', async () => {
    const dead = {
      kind: 'vault',
      address: 'http://127.0.0.1:9',
      auth: 'token',
      engine: 'kv2',
      path: 'app',
    };
    const { source, binding } = await bind(
      { config: dead, credential: { token: `${MARK}-token` } },
      environment({ APP_TOKEN: 'password' }),
      { mode: 'optional' },
    );
    const good = await bind(fixed(`${MARK}-good`), environment({ APP_GOOD: 'value' }));
    // One that does not work lets nobody else decide about its variables.
    await bind(fixed(`${MARK}-lower`), environment({ APP_TOKEN: 'value' }));
    const [broken, healthy] = [await running({ secretBindingIds: [binding.id] }), await running()];
    const why = 'Vault did not answer: it cannot be reached';
    const [greeting, token, fine, ...note] = await run(
      broken.sessionId,
      'hello\n/env APP_TOKEN\n/fingerprint APP_GOOD\n/note',
    );
    expect([greeting, token, fine]).toEqual(['Echo: hello', 'unset', fingerprint(`${MARK}-good`)]);
    expect(note.join()).toContain(`This turn started without the connection "${source.name}": ${why}.`);
    expect(await resolutions(source.id)).toEqual(['failed turn']);
    expect(await resolutions(good.source.id)).toEqual(['ok turn']);
    expect((await run(healthy.sessionId, 'hello\n/note')).join()).not.toContain('started without');
    expect(await news(healthy.sessionId)).toEqual([]);

    // Once in the conversation, and with every message for the agent.
    expect((await run(broken.sessionId, 'again\n/note')).join()).toContain(why);
    expect(await news(broken.sessionId)).toEqual([`${source.name}: unavailable, ${why}`]);
    const view = await ask<SecretSourceView>(admin, 'GET', `/secret-sources/${source.id}`);
    expect(view.failure).toMatchObject({ code: 'unavailable', problem: why, sessions: 1 });
    const listed = await ask<SessionSecretBindingList>(
      member,
      'GET',
      `/sessions/${broken.sessionId}/secret-bindings`,
    );
    const shown = listed.items.find(({ id }) => id === binding.id);
    expect(shown?.source.problem).toMatchObject({ code: 'unavailable', reason: why });

    await ask(admin, 'PATCH', `/secret-sources/${source.id}`, { status: 'disabled' });
    expect(await run(broken.sessionId, 'hello')).toEqual(['Echo: hello']);
    expect((await news(broken.sessionId)).at(-1)).toBe(`${source.name}: disabled, it is disabled`);

    const about = (await api.audit()).filter(
      ({ action, detail }) => action === 'session.started_without' && detail['id'] === source.id,
    );
    expect(about.map(({ detail }) => detail['code'])).toEqual(['unavailable', 'disabled']);
  });

  it('stop the turn before the harness starts where sessions need their connection', async () => {
    const dead = { kind: 'vault', address: 'http://127.0.0.1:9', auth: 'token', engine: 'kv2', path: 'app' };
    const { source } = await bind(
      { config: dead, credential: { token: `${MARK}-token` } },
      environment({ APP_TOKEN: 'password' }),
    );
    expect((await require(source.id)).required).toBe(true);
    const { sessionId, client } = await running();
    const turnId = await send(sessionId, 'hello');
    const refusal = `The connection "${source.name}" cannot be used: Vault did not answer: it cannot be reached.`;
    expect(await ended(turnId)).toMatchObject({ status: 'failed', error: refusal });
    // The runtime was never given the turn.
    expect(client.logs.join('')).not.toContain(turnId);
    expect(await news(sessionId)).toEqual([]);

    // An organization can decide for all of them.
    const key = 'connections.whenUnavailable';
    cleanups.push(() => settle({ key, clear: true }));
    await settle({ key, value: 'continue', locked: true });
    expect(await run(sessionId, 'hello')).toEqual(['Echo: hello']);
    await require(source.id, false);
    await settle({ key, value: 'refuse' });
    expect(await run(sessionId, 'hello')).toEqual([`failed: ${refusal}`]);
    await settle({ key, clear: true });
    expect(await run(sessionId, 'hello')).toEqual(['Echo: hello']);
  });

  it('are not given to a session that left their connection out, until it wants them again', async () => {
    const delivery = environment({ APP_TOKEN: 'value' });
    const { source, binding } = await bind(fixed(`${MARK}-always`), delivery);
    const { sessionId } = await running({ leftOutSecretBindingIds: [binding.id] });
    expect(await run(sessionId, '/env APP_TOKEN')).toEqual(['unset']);
    expect(await resolutions(source.id)).toEqual([]);
    const choose = (leftOutBindingIds: string[]) =>
      ask(member, 'PUT', `/sessions/${sessionId}/secret-bindings`, { bindingIds: [], leftOutBindingIds });
    await choose([]);
    expect(await run(sessionId, '/env APP_TOKEN')).toEqual(['set']);
    await choose([binding.id]);
    expect(await run(sessionId, '/env APP_TOKEN')).toEqual(['unset']);
    // Nothing of that is a failure.
    expect(await news(sessionId)).toEqual([]);
    // What sessions need counts again.
    await require(source.id);
    expect(await run(sessionId, '/env APP_TOKEN')).toEqual(['set']);
  });

  it.runIf(vault)('name a field that the source does not have', async () => {
    if (!vault) return;
    const path = `fields-${randomUUID()}`;
    await vault.put(path, { password: `${MARK}-x` });
    const token = await vault.token(await vault.policy([`secret/data/${path}`]));
    const { source } = await bind(
      {
        config: { kind: 'vault', address: vault.address, auth: 'token', engine: 'kv2', path },
        credential: { token },
      },
      environment({ APP_TOKEN: 'passwort' }),
    );
    const { sessionId } = await running();
    expect(await run(sessionId, '/env APP_TOKEN')).toEqual(['unset']);
    expect(await news(sessionId)).toEqual([`${source.name}: unavailable, it has no field "passwort"`]);
    await require(source.id);
    expect(await run(sessionId, 'hello')).toEqual([
      `failed: The connection "${source.name}" cannot be used: it has no field "passwort".`,
    ]);
  });

  it.runIf(vault)('follow a real Vault, and say when its token expired between two turns', async () => {
    if (!vault) return;
    const path = `turns-${randomUUID()}`;
    const policy = await vault.policy([`secret/data/${path}`]);
    const config = { kind: 'vault', address: vault.address, engine: 'kv2', path };
    const put = async (value: string) => {
      await vault.put(path, { password: value });
    };
    await put(`${MARK}-vault-1`);
    const role = await bind(
      { config: { ...config, auth: 'approle' }, credential: await vault.appRole(policy, '1s') },
      environment({ APP_ROLE: 'password' }),
    );
    const { sessionId } = await running();
    expect(await run(sessionId, '/fingerprint APP_ROLE')).toEqual([fingerprint(`${MARK}-vault-1`)]);

    const token = await bind(
      { config: { ...config, auth: 'token' }, credential: { token: await vault.token(policy, '2s') } },
      environment({ APP_TOKEN: 'password' }),
    );
    expect(await run(sessionId, '/fingerprint APP_TOKEN')).toEqual([fingerprint(`${MARK}-vault-1`)]);
    await put(`${MARK}-vault-2`);
    await sleep(3_500);
    await sleepAndWake(sessionId);
    // The other one goes on.
    expect(await run(sessionId, '/env APP_TOKEN\n/fingerprint APP_ROLE')).toEqual([
      'unset',
      fingerprint(`${MARK}-vault-2`),
    ]);
    await change(token.source.id, {
      config: { ...config, auth: 'token' },
      credential: { token: await vault.token(policy, '1h') },
    });
    const back = await run(sessionId, 'hello\n/fingerprint APP_TOKEN\n/note');
    expect(back.slice(0, 2)).toEqual(['Echo: hello', fingerprint(`${MARK}-vault-2`)]);
    expect(back.join()).toContain(`Available again: "${token.source.name}".`);
    expect(await news(sessionId)).toEqual([
      `${token.source.name}: unavailable, Vault refused the secret`,
      `${token.source.name}: back`,
    ]);
    await ask(admin, 'DELETE', `/secret-bindings/${token.binding.id}`);
    // The role logs in again each time.
    expect(await run(sessionId, '/fingerprint APP_ROLE')).toEqual([fingerprint(`${MARK}-vault-2`)]);
    expect((await resolutions(role.source.id)).every((entry) => entry === 'ok turn')).toBe(true);
  });
});

describe('credentials that sources make for one turn', () => {
  const leases = (sourceId: string) =>
    api.db.owner
      .selectFrom('secret_leases')
      .innerJoin('secrets', 'secrets.id', 'secret_leases.secret_id')
      .select(['outcome', 'secrets.revoked_at as forgotten'])
      .where('source_id', '=', sourceId)
      .execute();
  const works = async (token: string | undefined) => {
    const response = await fetch(`${vault?.address ?? ''}/v1/auth/token/lookup-self`, {
      headers: { 'x-vault-token': token ?? '' },
    });
    return response.status === 200;
  };
  const vaultToken = async () => {
    if (!vault) throw new Error('no Vault');
    const policy = await vault.policy([`secret/data/${randomUUID()}`]);
    const config = { kind: 'vault', address: vault.address, auth: 'approle', engine: 'none' };
    return bind({ config, credential: await vault.appRole(policy, '10m') }, { type: 'vault_token' });
  };

  it.runIf(vault)('are ended with the turn', async () => {
    const { source } = await vaultToken();
    const { sessionId, client } = await runningRaw();
    const turnId = await send(sessionId, 'hello');
    const { VAULT_ADDR, VAULT_TOKEN } = (await client.next('turn.start')).secretEnv;
    expect(VAULT_ADDR).toBe(vault?.address);
    expect(await works(VAULT_TOKEN)).toBe(true);
    expect(await leases(source.id)).toEqual([{ outcome: null, forgotten: null }]);

    client.event(turnId, 1, { type: 'session.started', harnessSessionId: 'raw' });
    client.event(turnId, 2, { type: 'turn.completed', ok: true, denied: [] });
    await until(async () => (await leases(source.id))[0]?.outcome === 'revoked', 'the token to end');
    expect(await works(VAULT_TOKEN)).toBe(false);
    // What it took to end it is gone too.
    expect((await leases(source.id))[0]?.forgotten).toBeInstanceOf(Date);
    const written = JSON.stringify(await api.audit()) + api.logs.join('');
    expect(written).toContain('secret_source.end');
    expect(written).not.toContain(VAULT_TOKEN);
  });

  it.runIf(vault)('are ended at once when an admin turns the source off', async () => {
    const { source } = await vaultToken();
    const { sessionId, client } = await runningRaw();
    await send(sessionId, 'hello');
    const { VAULT_TOKEN } = (await client.next('turn.start')).secretEnv;
    expect(await works(VAULT_TOKEN)).toBe(true);
    await ask(admin, 'PATCH', `/secret-sources/${source.id}`, { status: 'disabled' });
    await until(async () => !(await works(VAULT_TOKEN)), 'the token to end');
  });

  it('come from AWS without a stored key, for a role that trusts this installation', async () => {
    const config = {
      ...{ kind: 'aws_role', region: 'eu-west-1', roleArn: 'arn:aws:iam::111122223333:role/agents' },
      auth: 'web_identity',
    };
    // What AWS does: it reads the keys from the public address, and compares what the policy names.
    const claims: Record<string, unknown>[] = [];
    sts.trust = async (token) => {
      const base = `${api.url}/api/v1/identity`;
      const metadata = (await (await fetch(`${base}/.well-known/openid-configuration`)).json()) as {
        issuer: string;
      };
      const { keys } = (await (await fetch(`${base}/keys`)).json()) as { keys: JsonWebKey[] };
      const [head = '', body = '', signature = ''] = token.split('.');
      const key = createPublicKey({ key: keys[0] ?? {}, format: 'jwk' });
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, unknown>;
      claims.push(payload);
      const signed = Buffer.from(`${head}.${body}`);
      return (
        verify('sha256', signed, key, Buffer.from(signature, 'base64url')) &&
        payload['iss'] === metadata.issuer
      );
    };
    cleanups.push(() => (sts.trust = null));
    const { source } = await bind({ config }, { type: 'aws_container' });
    expect(source.credential).toBeNull();
    expect(source.identity).toEqual({
      issuer: 'http://127.0.0.1:5173/api/v1/identity',
      subject: `organization:${api.acme.organizationId}:connection:${source.id}`,
      audience: 'sts.amazonaws.com',
      reachable: false,
    });
    const { sessionId, client } = await runningRaw();
    await send(sessionId, 'hello');
    expect((await client.next('turn.start')).credentials).toEqual({ aws: true, awsRegion: 'eu-west-1' });
    expect(claims.at(-1)).toMatchObject({
      sub: source.identity?.subject,
      aud: 'sts.amazonaws.com',
      'https://aws.amazon.com/tags': { principal_tags: { 'yoke:session': [sessionId] } },
    });
    const checked = await ask<SecretSourceView>(admin, 'POST', `/secret-sources/${source.id}/validate`);
    expect(checked.validation.problem).toBeNull();
    expect(checked.lastUsedAt).not.toBeNull();
    const written = JSON.stringify(await api.audit()) + api.logs.join('');
    expect(written).not.toContain(sts.requests.at(-1)?.['WebIdentityToken']);
  });

  it('end when the settings take their kind away, and are never longer than they allow', async () => {
    const role = {
      config: { kind: 'aws_role', region: 'eu-west-1', roleArn: 'arn:aws:iam::111122223333:role/agents' },
      credential: { accessKeyId: 'AKIASYNTHETIC', secretAccessKey: `${MARK}-base` },
    };
    const { source } = await bind(role, { type: 'aws_container' });
    const write = (...changes: object[]) =>
      ask(admin, 'PUT', '/settings', { scope: 'organization', changes });
    cleanups.push(() =>
      write(
        { key: 'connections.enabledKinds', clear: true },
        { key: 'connections.maxCredentialSeconds', clear: true },
      ),
    );
    await write({ key: 'connections.maxCredentialSeconds', value: 900 });
    const { sessionId } = await running();
    expect(await run(sessionId, 'hello')).toEqual(['Echo: hello']);
    expect(sts.requests.at(-1)?.['DurationSeconds']).toBe('900');
    await write({ key: 'connections.enabledKinds', value: ['vault'] });
    expect(await run(sessionId, 'hello\n/env AWS_CONTAINER_CREDENTIALS_FULL_URI')).toEqual([
      'Echo: hello',
      'unset',
    ]);
    expect(await news(sessionId)).toEqual([
      `${source.name}: not_allowed, the settings do not allow connections of its kind`,
    ]);
  });
});

describe('a program that asks during the turn', () => {
  it('gets what the source has by then, until the binding ends', async () => {
    const { source, binding } = await bind(fixed(`${MARK}-1`), environment({ APP_TOKEN: 'value' }));
    const { sessionId } = await running();
    const script = (seconds: number) =>
      `/fingerprint APP_TOKEN\n/slow ${String(seconds)}\n/refresh APP_TOKEN\n/slow ${String(seconds)}\n/refresh APP_TOKEN`;
    const turnId = await send(sessionId, script(1.5));
    const steps = (count: number) =>
      until(async () => (await said(turnId)).length > count, `the end of step ${String(count)}`);
    await steps(1);
    await change(source.id, fixed(`${MARK}-2`));
    await steps(3);
    await ask(admin, 'DELETE', `/secret-bindings/${binding.id}`);
    expect((await ended(turnId)).status).toBe('completed');
    const answers = await said(turnId);
    expect([answers[0], answers[2], answers[4]]).toEqual([
      fingerprint(`${MARK}-1`),
      fingerprint(`${MARK}-2`),
      'refused: the session has no secret bindings any more',
    ]);
    expect(await resolutions(source.id)).toEqual(['ok turn', 'ok refresh']);
  });

  it('gets keys of an AWS role that are not in the environment', async () => {
    const role = {
      config: { kind: 'aws_role', region: 'eu-west-1', roleArn: 'arn:aws:iam::111122223333:role/agents' },
      credential: { accessKeyId: 'AKIASYNTHETIC', secretAccessKey: `${MARK}-base` },
    };
    const { source } = await bind(role, { type: 'aws_container' });
    const issuedBefore = sts.issued.length;
    const { sessionId, client, resumeToken } = await runningRaw();
    const turnId = await send(sessionId, 'hello');
    const start = await client.next('turn.start');
    expect([start.secretEnv, start.credentials]).toEqual([{}, { aws: true, awsRegion: 'eu-west-1' }]);
    expect(sts.requests.at(-1)?.['RoleSessionName']).toBe(`yoke-${sessionId}`);

    // Sent again after a lost connection, the same turn uses what was read a moment ago.
    client.drop();
    const second = await RawRuntime.connect(api, resumeToken);
    cleanups.push(() => {
      second.drop();
    });
    expect((await second.next('turn.start')).turnId).toBe(turnId);
    expect(sts.issued.length - issuedBefore).toBe(1);

    second.event(turnId, 1, { type: 'session.started', harnessSessionId: 'raw' });
    const request = (turn: string, kind: 'aws' | 'environment') => {
      const requestId = randomUUID();
      second.send({ type: 'credentials.request', turnId: turn, requestId, kind });
      return until(
        () => second.all('credentials.result').find((frame) => frame.requestId === requestId)?.result,
        'the credentials',
      );
    };
    api.clock.advance(11);
    const answer = await request(turnId, 'aws');
    const keys = sts.issued.at(-1);
    expect(sts.issued.length - issuedBefore).toBe(2);
    expect(answer).toEqual({
      ok: true,
      values: {
        AWS_ACCESS_KEY_ID: keys?.accessKeyId,
        AWS_SECRET_ACCESS_KEY: keys?.secretAccessKey,
        AWS_SESSION_TOKEN: keys?.sessionToken,
      },
      expiresAt: new Date(api.clock.now().getTime() + 3_600_000).toISOString(),
    });
    expect(await request(turnId, 'environment')).toEqual({ ok: true, values: {}, expiresAt: null });

    sts.refuseWith = 'AccessDenied';
    api.clock.advance(11);
    const refused = await request(turnId, 'aws');
    sts.refuseWith = null;
    expect(refused).toEqual({
      ok: false,
      error: `The connection "${source.name}" cannot be used: AWS does not allow these keys to assume the role, or the external ID is wrong.`,
    });
    // A turn that is over, or of somebody else, gets nothing.
    second.event(turnId, 2, { type: 'turn.completed', ok: true, denied: [] });
    await ended(turnId);
    for (const turn of [turnId, randomUUID()]) {
      expect(await request(turn, 'aws')).toEqual({ ok: false, error: 'the turn is over' });
    }
    const written = JSON.stringify(await api.audit()) + api.logs.join('');
    expect(sts.issued.filter(({ sessionToken }) => written.includes(sessionToken))).toEqual([]);
    expect(await resolutions(source.id)).toEqual(['ok turn', 'ok refresh', 'failed refresh']);
  });
});
