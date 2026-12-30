import type { RepositoryAction, RepositoryChanges } from '@yoke/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  claimGitConnect,
  claimPullRequest,
  clearRepositoryChanges,
  connectGitAccount,
  createGitConnect,
  createMachineGeneration,
  createRepositoryOperation,
  createSession,
  disconnectGitAccount,
  finishRepositoryOperation,
  getRepositoryChanges,
  getRepositoryOperation,
  getSession,
  getSessionRepositories,
  insertSecret,
  listGitAccounts,
  listOpenRepositoryOperations,
  lockGitAccount,
  releasePullRequest,
  revokePersonalAccess,
  setRepositoryChanges,
  takeRepositoryOperations,
  updateGitAccount,
  updateSessionRepository,
} from './repositories/index.ts';
import { withTenant, type Trx } from './tenancy.ts';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  sessionInput,
  type TestTenant,
} from './testing.ts';
import { newId } from './values.ts';

const now = new Date('2030-01-01T00:00:00.000Z');
const later = new Date(now.getTime() + 60_000);
let db: MigratedDatabase;
let acme: TestTenant;
let globex: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme, globex } = await loadTenants(db.owner));
});
afterAll(() => db.drop());

const inAcme = <T>(work: (trx: Trx) => Promise<T>) => withTenant(db.app, acme, work);

async function newSecret(trx: Trx): Promise<string> {
  const id = newId();
  const sealed = {
    keyId: 'k',
    wrappedKey: Buffer.from('w'),
    nonce: Buffer.from('n'),
    ciphertext: Buffer.from('x'),
  };
  await insertSecret(trx, acme, {
    id,
    ownerUserId: acme.userId,
    kind: 'git.account',
    name: 'x',
    version: 1,
    fingerprint: '00000000',
    sealed,
    now,
  });
  return id;
}
const connect = (login: string, hostUserId: string, at = now) =>
  inAcme(async (trx) =>
    connectGitAccount(trx, acme, {
      host: 'github',
      hostUserId,
      login,
      displayName: null,
      auth: 'app',
      secretId: await newSecret(trx),
      expiresAt: later,
      now: at,
    }),
  );

it('brings an account back when the same person at the host connects again, and its sessions with it', async () => {
  const { account, replacedSecretId } = await connect('ada', '7');
  expect(replacedSecretId).toBeNull();
  const session = await inAcme(async (trx) => {
    const repository = {
      host: 'github',
      fullName: 'acme/web',
      url: 'https://github.com/acme/web',
      accountId: account.id,
      requestedRef: 'main',
    } as const;
    return (await createSession(trx, acme, { ...sessionInput(acme, now), repositories: [repository] }))
      .session;
  });
  expect(session.repository).toEqual({
    id: expect.any(String) as string,
    host: 'github',
    fullName: 'acme/web',
    url: 'https://github.com/acme/web',
    accountId: account.id,
    requestedRef: 'main',
    branch: null,
    commit: null,
    directory: null,
    status: 'pending',
    problem: null,
    baseBranch: null,
    workBranch: null,
    pullRequest: null,
  });

  await inAcme((trx) => disconnectGitAccount(trx, acme, { accountId: account.id, now }));
  expect(await inAcme((trx) => listGitAccounts(trx, acme))).toEqual([]);
  expect(await inAcme((trx) => lockGitAccount(trx, acme, account.id))).toBeUndefined();
  expect((await inAcme((trx) => getSession(trx, acme, session.id)))?.repository?.accountId).toBeNull();
  const held = await inAcme((trx) => getSessionRepositories(trx, acme, [session.id]));
  expect(held.get(session.id)?.[0]?.usesAccount).toBe(true);

  // A new name, but the same person there.
  const again = await connect('ada-lovelace', '7', later);
  expect(again.account).toMatchObject({ id: account.id, login: 'ada-lovelace', revokedAt: null });
  expect(again.replacedSecretId).toBe(account.secretId);
  expect((await inAcme((trx) => getSession(trx, acme, session.id)))?.repository?.accountId).toBe(account.id);
});

it('lists the account that was connected last first', async () => {
  const { account } = await connect('work', '8', new Date(later.getTime() + 1));
  const accounts = await inAcme((trx) => listGitAccounts(trx, acme, { userId: acme.userId }));
  expect(accounts.map(({ login }) => login)).toEqual(['work', 'ada-lovelace']);
  expect(await inAcme((trx) => listGitAccounts(trx, acme, { userId: newId() }))).toEqual([]);

  await inAcme((trx) => updateGitAccount(trx, acme, account.id, { reconnectRequiredAt: now }));
  const locked = await inAcme((trx) => lockGitAccount(trx, acme, account.id));
  expect(locked).toMatchObject({ secretVersion: 1, account: { reconnectRequired: true, expiresAt: later } });
});

it('keeps what the machine said about the repository of a session', async () => {
  const repository = {
    host: 'github',
    fullName: 'a/b',
    url: 'https://github.com/a/b',
    accountId: null,
    requestedRef: null,
  } as const;
  const { session } = await inAcme((trx) =>
    createSession(trx, acme, { ...sessionInput(acme, now), repositories: [repository] }),
  );
  const update = (change: Parameters<typeof updateSessionRepository>[3]) =>
    inAcme(async (trx) => {
      await updateSessionRepository(trx, acme, session.repository?.id ?? '', change);
      return (await getSessionRepositories(trx, acme, [session.id])).get(session.id)?.[0];
    });
  expect(await update({ status: 'failed', problem: 'unreachable', now })).toMatchObject({
    status: 'failed',
    problem: 'unreachable',
    generation: null,
    usesAccount: false,
  });
  const ready = { status: 'ready', problem: null, generation: 1, branch: 'main', commit: 'c' } as const;
  expect(await update({ ...ready, now })).toMatchObject(ready);
  expect(await update({ branch: null, now })).toMatchObject({ ...ready, branch: null });
});

const REPOSITORY = {
  host: 'github',
  fullName: 'a/b',
  url: 'https://github.com/a/b',
  accountId: null,
  requestedRef: null,
} as const;
const newSession = async (repository: object = {}) =>
  (
    await inAcme((trx) =>
      createSession(trx, acme, {
        ...sessionInput(acme, now),
        title: 'Fix the login',
        repositories: [{ ...REPOSITORY, ...repository }],
      }),
    )
  ).session;

it('keeps several repositories of a session apart, in their order, and each only once', async () => {
  const api = { ...REPOSITORY, fullName: 'a/api', url: 'https://github.com/a/api' };
  const create = (...repositories: (typeof api | typeof REPOSITORY)[]) =>
    inAcme((trx) => createSession(trx, acme, { ...sessionInput(acme, now), repositories }));
  const { session } = await create(REPOSITORY, api);
  expect(session.repositories?.map(({ fullName }) => fullName)).toEqual(['a/b', 'a/api']);
  expect(session.repository).toEqual(session.repositories?.[0]);
  const second = session.repositories?.[1]?.id ?? '';
  await inAcme((trx) => updateSessionRepository(trx, acme, second, { directory: 'api', now }));
  const after = await inAcme((trx) => getSession(trx, acme, session.id));
  expect(after?.repositories?.map(({ directory }) => directory)).toEqual([null, 'api']);
  await expect(create(api, { ...api, fullName: 'A/API' })).rejects.toThrow('session_repositories_name');
});

it('names the branch of a session when it is created, where one is wanted', async () => {
  const session = await newSession({ branchPattern: 'yoke/{id}-{title}' });
  expect(session.repository?.workBranch).toBe(`yoke/${session.id.slice(-8)}-fix-the-login`);
  expect((await newSession()).repository?.workBranch).toBeNull();
});

it('keeps the last report, and lets one request at a time open a pull request', async () => {
  const { id: sessionId, repository } = await newSession();
  const id = repository?.id ?? '';
  expect(await inAcme((trx) => getRepositoryChanges(trx, acme, id))).toBeUndefined();
  const changes: RepositoryChanges = {
    branch: 'work',
    commit: 'c'.repeat(40),
    base: 'main',
    published: false,
    counts: { files: 1, additions: 2, deletions: 0, uncommitted: 1, ahead: 0, behind: 0, unpushed: 0 },
    files: [],
    commits: [],
  };
  await inAcme((trx) => setRepositoryChanges(trx, acme, id, { changes, now }));
  expect(await inAcme((trx) => getRepositoryChanges(trx, acme, id))).toEqual({ changes, at: now });
  expect((await inAcme((trx) => getSession(trx, acme, sessionId)))?.repository).toMatchObject({
    branch: 'work',
  });

  await inAcme((trx) => clearRepositoryChanges(trx, acme, id));
  expect(await inAcme((trx) => getRepositoryChanges(trx, acme, id))).toBeUndefined();

  const claim = (since: Date) => inAcme((trx) => claimPullRequest(trx, acme, id, { since, now: later }));
  expect(await claim(now)).toBe(true);
  expect(await claim(now)).toBe(false);
  // The one before got lost.
  expect(await claim(later)).toBe(true);
  await inAcme((trx) => releasePullRequest(trx, acme, id));
  expect(await claim(now)).toBe(true);
});

it('asks a machine once, takes one answer from it, and forgets diffs', async () => {
  const { id: sessionId, repository } = await newSession();
  const repositoryId = repository?.id ?? '';
  const machine = await inAcme((trx) =>
    createMachineGeneration(trx, acme, { sessionId, profileVersionId: acme.profileVersionId, now }),
  );
  if (!machine.ok) throw new Error(machine.error);
  const machineId = machine.value.id;
  const binding = { organizationId: acme.organizationId, sessionId, machineId, generation: 1 };
  const ask = (action: RepositoryAction, at = now) =>
    inAcme((trx) =>
      createRepositoryOperation(trx, acme, {
        ...{ sessionId, repositoryId, machineId },
        via: null,
        action,
        author: null,
        expiresAt: new Date(at.getTime() + 30_000),
        now: at,
      }),
    );
  const take = (at = now, of = machineId) =>
    inAcme((trx) => takeRepositoryOperations(trx, { ...binding, machineId: of }, at));
  const finish = (operationId: string, of = machineId) =>
    inAcme((trx) =>
      finishRepositoryOperation(
        trx,
        { ...binding, machineId: of },
        { operationId, outcome: { ok: false, problem: 'busy', error: 'x' }, now },
      ),
    );
  const diff = await ask({ kind: 'diff', path: 'a.txt' });
  const push = await ask({ kind: 'push' });
  expect(await finish(push.id)).toBeUndefined();
  expect(await take(now, newId())).toEqual([]);
  expect((await take()).map(({ id }) => id)).toEqual([diff.id, push.id]);
  expect(await take()).toEqual([]);
  const open = (at: Date) => inAcme((trx) => listOpenRepositoryOperations(trx, acme, { sessionId, now: at }));
  expect(await open(now)).toHaveLength(2);
  expect(await open(later)).toHaveLength(0);

  expect(await finish(push.id, newId())).toBeUndefined();
  expect(await finish(push.id)).toMatchObject({ outcome: { problem: 'busy' } });
  expect(await finish(push.id)).toBeUndefined();

  // Nobody sends what expired, and the next request takes old diffs with it.
  const late = await ask({ kind: 'refresh' });
  expect(await take(later)).toEqual([]);
  await ask({ kind: 'refresh' }, later);
  const get = (operationId: string, tenant = acme) =>
    withTenant(db.app, tenant, (trx) => getRepositoryOperation(trx, tenant, { sessionId, operationId }));
  expect(await get(diff.id)).toBeUndefined();
  expect(await get(late.id)).toMatchObject({ id: late.id, outcome: null });
  expect(await get(late.id, globex)).toBeUndefined();
});

it('uses a connection that was started once', async () => {
  const state = await inAcme((trx) =>
    createGitConnect(trx, acme, { host: 'github', clientId: 'c', expiresAt: later, now }),
  );
  expect(await claimGitConnect(db.app, state)).toEqual({
    organizationId: acme.organizationId,
    userId: acme.userId,
    host: 'github',
    clientId: 'c',
    expiresAt: later,
  });
  expect(await claimGitConnect(db.app, state)).toBeUndefined();
});

it('shows nothing to another organization, and ends with the membership', async () => {
  expect(await withTenant(db.app, globex, (trx) => listGitAccounts(trx, globex))).toEqual([]);
  const held = await inAcme((trx) => listGitAccounts(trx, acme));
  const secrets = await inAcme((trx) => revokePersonalAccess(trx, acme, { userId: acme.userId, now }));
  expect(secrets).toEqual(expect.arrayContaining(held.map(({ secretId }) => secretId)));
  expect(await inAcme((trx) => listGitAccounts(trx, acme))).toEqual([]);
});
