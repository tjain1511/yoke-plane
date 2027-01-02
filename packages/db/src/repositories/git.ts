import type {
  CommitAuthor,
  GitAccountAuth,
  GitCloneProblem,
  GitHostKind,
  PullRequest,
  RepositoryTask,
  RepositoryChanges,
  RepositoryOutcome,
  SessionRepository,
} from '@yoke/contracts';
import { workBranchName } from '@yoke/domain';
import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database } from '../schema.ts';
import { notifyRightsChange } from './rights-changes.ts';
import type { TenantContext, TenantScope, Trx } from '../tenancy.ts';
import { hashToken, newToken } from '../tokens.ts';
import { newId, storableText, toJson } from '../values.ts';
import type { RuntimeBinding } from './runtime-tokens.ts';

// ---------------------------------------------------------------- The App of an organization

export interface GitApp {
  slug: string;
  clientId: string;
  clientSecretId: string;
  updatedAt: Date;
}

export async function getGitApp(
  trx: Trx,
  tenant: TenantScope,
  host: GitHostKind,
): Promise<GitApp | undefined> {
  return trx
    .selectFrom('git_apps')
    .select([
      'slug',
      'client_id as clientId',
      'client_secret_id as clientSecretId',
      'updated_at as updatedAt',
    ])
    .where('organization_id', '=', tenant.organizationId)
    .where('host', '=', host)
    .executeTakeFirst();
}

/** Revoke the client secret that this drops in the same transaction. */
export async function putGitApp(
  trx: Trx,
  ctx: TenantContext,
  { host, slug, clientId, clientSecretId, updatedAt }: GitApp & { host: GitHostKind },
): Promise<void> {
  const change = {
    slug,
    client_id: clientId,
    client_secret_id: clientSecretId,
    updated_by: ctx.userId,
    updated_at: updatedAt,
  };
  await trx
    .insertInto('git_apps')
    .values({ organization_id: ctx.organizationId, host, ...change })
    .onConflict((conflict) => conflict.columns(['organization_id', 'host']).doUpdateSet(change))
    .execute();
}

/** Returns the secret to revoke in the same transaction. */
export async function deleteGitApp(
  trx: Trx,
  tenant: TenantScope,
  host: GitHostKind,
): Promise<string | undefined> {
  const row = await trx
    .deleteFrom('git_apps')
    .where('organization_id', '=', tenant.organizationId)
    .where('host', '=', host)
    .returning('client_secret_id')
    .executeTakeFirst();
  return row?.client_secret_id;
}

// ---------------------------------------------------------------- Accounts

/** What one person connected at a host. Its credential is the secret `secretId`. */
export interface GitAccount {
  id: string;
  userId: string;
  host: GitHostKind;
  hostUserId: string;
  login: string;
  displayName: string | null;
  auth: GitAccountAuth;
  secretId: string;
  expiresAt: Date | null;
  reconnectRequired: boolean;
  createdAt: Date;
  connectedAt: Date;
  revokedAt: Date | null;
}

const toAccount = (row: Selectable<Database['git_accounts']>): GitAccount => ({
  id: row.id,
  userId: row.user_id,
  host: row.host,
  hostUserId: row.host_user_id,
  login: row.login,
  displayName: row.display_name,
  auth: row.auth,
  secretId: row.secret_id,
  expiresAt: row.expires_at,
  reconnectRequired: row.reconnect_required_at !== null,
  createdAt: row.created_at,
  connectedAt: row.connected_at,
  revokedAt: row.revoked_at,
});

/** The connected accounts of one person, or of everybody. The one connected last comes first. */
export async function listGitAccounts(
  trx: Trx,
  tenant: TenantScope,
  { userId }: { userId?: string } = {},
): Promise<GitAccount[]> {
  let select = trx
    .selectFrom('git_accounts')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('revoked_at', 'is', null);
  if (userId !== undefined) select = select.where('user_id', '=', userId);
  const rows = await select.orderBy('connected_at', 'desc').orderBy('id', 'desc').execute();
  return rows.map(toAccount);
}

/** Any account of the organization, disconnected ones included. Check the owner before using it. */
export async function getGitAccount(
  trx: Trx,
  tenant: TenantScope,
  accountId: string,
): Promise<GitAccount | undefined> {
  const row = await trx
    .selectFrom('git_accounts')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', accountId)
    .executeTakeFirst();
  return row && toAccount(row);
}

/**
 * Connects an account of the acting user, or brings back the one they had for the same identity. Returns
 * the credential that it replaced, to revoke in the same transaction.
 */
export async function connectGitAccount(
  trx: Trx,
  ctx: TenantContext,
  input: Pick<
    GitAccount,
    'host' | 'hostUserId' | 'login' | 'displayName' | 'auth' | 'secretId' | 'expiresAt'
  > & { now: Date },
): Promise<{ account: GitAccount; replacedSecretId: string | null }> {
  await notifyRightsChange(trx, ctx);
  const identity = {
    organization_id: ctx.organizationId,
    user_id: ctx.userId,
    host: input.host,
    host_user_id: input.hostUserId,
  };
  const change = {
    login: storableText(input.login),
    display_name: input.displayName === null ? null : storableText(input.displayName),
    auth: input.auth,
    secret_id: input.secretId,
    expires_at: input.expiresAt,
    reconnect_required_at: null,
    connected_at: input.now,
    revoked_at: null,
  };
  const before = await trx
    .selectFrom('git_accounts')
    .select('secret_id')
    .where((eb) => eb.and(identity))
    .forNoKeyUpdate()
    .executeTakeFirst();
  const row = await trx
    .insertInto('git_accounts')
    .values({ id: newId(), ...identity, ...change, created_at: input.now })
    .onConflict((conflict) =>
      conflict.columns(['organization_id', 'user_id', 'host', 'host_user_id']).doUpdateSet(change),
    )
    .returningAll()
    .executeTakeFirstOrThrow();
  return { account: toAccount(row), replacedSecretId: before?.secret_id ?? null };
}

/** Revoke its secret in the same transaction. Idempotent. */
export async function disconnectGitAccount(
  trx: Trx,
  tenant: TenantScope,
  { accountId, now }: { accountId: string; now: Date },
): Promise<void> {
  await notifyRightsChange(trx, tenant);
  await trx
    .updateTable('git_accounts')
    .set({ revoked_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', accountId)
    .where('revoked_at', 'is', null)
    .execute();
}

/**
 * Holds a connected account until the transaction ends, so that only one process renews its credential
 * at a time. The version tells whether somebody else did meanwhile.
 */
export async function lockGitAccount(
  trx: Trx,
  tenant: TenantScope,
  accountId: string,
): Promise<{ account: GitAccount; secretVersion: number } | undefined> {
  const row = await trx
    .selectFrom('git_accounts')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', accountId)
    .where('revoked_at', 'is', null)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (!row) return undefined;
  // Read after the lock was granted, or it would be the version from before the wait.
  const secret = await trx
    .selectFrom('secrets')
    .select('version')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', row.secret_id)
    .executeTakeFirstOrThrow();
  return { account: toAccount(row), secretVersion: secret.version };
}

/** After its credential was renewed, or refused (`reconnectRequiredAt`). */
export async function updateGitAccount(
  trx: Trx,
  tenant: TenantScope,
  accountId: string,
  change: { expiresAt?: Date | null; reconnectRequiredAt?: Date | null },
): Promise<void> {
  await trx
    .updateTable('git_accounts')
    .set((eb) => ({
      // Setting one column to itself keeps an empty change valid.
      login: eb.ref('login'),
      expires_at: change.expiresAt,
      reconnect_required_at: change.reconnectRequiredAt,
    }))
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', accountId)
    .where('revoked_at', 'is', null)
    .execute();
}

// ---------------------------------------------------------------- Connections that were started

export interface GitConnect extends TenantScope {
  userId: string;
  host: GitHostKind;
  clientId: string;
  expiresAt: Date;
}

/** Remembers that somebody was sent to the host and returns the state, which only its hash is kept of. */
export async function createGitConnect(
  trx: Trx,
  ctx: TenantContext,
  input: Pick<GitConnect, 'host' | 'clientId' | 'expiresAt'> & { now: Date },
): Promise<string> {
  await trx
    .deleteFrom('git_oauth_states')
    .where('organization_id', '=', ctx.organizationId)
    .where('expires_at', '<=', input.now)
    .execute();
  const state = newToken();
  await trx
    .insertInto('git_oauth_states')
    .values({
      state_hash: hashToken(state),
      organization_id: ctx.organizationId,
      user_id: ctx.userId,
      host: input.host,
      client_id: input.clientId,
      expires_at: input.expiresAt,
    })
    .execute();
  return state;
}

/** Cross-tenant: uses the state up and returns what it stands for, also when it has expired. */
export async function claimGitConnect(db: Db, state: string): Promise<GitConnect | undefined> {
  const { rows } = await sql<GitConnect>`
    select organization_id as "organizationId", user_id as "userId", host, client_id as "clientId",
      expires_at as "expiresAt"
    from claim_git_oauth_state(${hashToken(state)})`.execute(db);
  return rows[0];
}

// ---------------------------------------------------------------- Repositories of sessions

export interface NewSessionRepository {
  host: GitHostKind;
  fullName: string;
  url: string;
  accountId: string | null;
  requestedRef: string | null;
  /** `git.branchPattern`, for a session that gets a branch of its own. */
  branchPattern?: string | undefined;
}

/** The lowest `position` is where the agent starts. Left out: behind all others. */
export async function insertSessionRepository(
  trx: Trx,
  tenant: TenantScope,
  input: {
    session: { id: string; title: string };
    repository: NewSessionRepository;
    position?: number;
    now: Date;
  },
): Promise<string> {
  const { session, repository, now } = input;
  const { branchPattern } = repository;
  const last = async () => {
    const row = await trx
      .selectFrom('session_repositories')
      .select(({ fn }) => fn.max('position').as('position'))
      .where('organization_id', '=', tenant.organizationId)
      .where('session_id', '=', session.id)
      .executeTakeFirst();
    return row?.position ?? -1;
  };
  const position = input.position ?? (await last()) + 1;
  const id = newId();
  await trx
    .insertInto('session_repositories')
    .values({
      id,
      position,
      session_id: session.id,
      organization_id: tenant.organizationId,
      host: repository.host,
      full_name: repository.fullName,
      url: repository.url,
      account_id: repository.accountId,
      requested_ref: repository.requestedRef,
      work_branch: branchPattern === undefined ? null : workBranchName(branchPattern, session),
      updated_at: now,
    })
    .execute();
  return id;
}

/** A repository with the machine that has it. `usesAccount` stays true when the account is gone. */
export type HeldRepository = SessionRepository & {
  id: string;
  directory: string | null;
  generation: number | null;
  usesAccount: boolean;
};

/** After that the session does not have it any more. */
export async function removeSessionRepository(
  trx: Trx,
  tenant: TenantScope,
  repositoryId: string,
  now: Date,
): Promise<void> {
  await trx
    .updateTable('session_repositories')
    .set({ removed_at: now, updated_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', repositoryId)
    .execute();
}

/** By session, in their order, without those that were removed. Sessions without a repository are missing. */
export async function getSessionRepositories(
  trx: Trx,
  tenant: TenantScope,
  sessionIds: readonly string[],
): Promise<Map<string, HeldRepository[]>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('session_repositories as r')
    .leftJoin('git_accounts as a', (join) =>
      join.onRef('a.id', '=', 'r.account_id').on('a.revoked_at', 'is', null),
    )
    // Without the report, which is large.
    .select([
      'r.id',
      'r.session_id',
      'r.directory',
      'r.host',
      'r.full_name',
      'r.url',
      'r.account_id',
      'r.requested_ref',
      'r.branch',
      'r.commit_sha',
      'r.status',
      'r.problem',
      'r.generation',
      'r.base_branch',
      'r.work_branch',
      'r.pull_request',
      'a.id as connectedAccountId',
    ])
    .where('r.organization_id', '=', tenant.organizationId)
    .where('r.session_id', 'in', sessionIds)
    .where('r.removed_at', 'is', null)
    .orderBy('r.position')
    .orderBy('r.id')
    .execute();
  const held = new Map<string, HeldRepository[]>();
  for (const row of rows) {
    const repository: HeldRepository = {
      id: row.id,
      host: row.host,
      fullName: row.full_name,
      url: row.url,
      accountId: row.connectedAccountId,
      requestedRef: row.requested_ref,
      branch: row.branch,
      commit: row.commit_sha,
      directory: row.directory,
      status: row.status,
      problem: row.problem,
      baseBranch: row.base_branch,
      workBranch: row.work_branch,
      pullRequest: row.pull_request,
      generation: row.generation,
      usesAccount: row.account_id !== null,
    };
    held.set(row.session_id, [...(held.get(row.session_id) ?? []), repository]);
  }
  return held;
}

/** What is left out stays as it is. */
export async function updateSessionRepository(
  trx: Trx,
  tenant: TenantScope,
  repositoryId: string,
  change: {
    branch?: string | null;
    commit?: string | null;
    status?: SessionRepository['status'];
    problem?: GitCloneProblem | null;
    generation?: number;
    baseBranch?: string | null;
    directory?: string;
    pullRequest?: PullRequest;
    now: Date;
  },
): Promise<void> {
  await trx
    .updateTable('session_repositories')
    .set({
      branch: change.branch,
      commit_sha: change.commit,
      status: change.status,
      problem: change.problem,
      generation: change.generation,
      base_branch: change.baseBranch,
      directory: change.directory,
      ...(change.pullRequest && { pull_request: toJson(change.pullRequest) }),
      updated_at: change.now,
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', repositoryId)
    .execute();
}

// ---------------------------------------------------------------- Work in them

/** The last report about the changes in a repository. */
export async function getRepositoryChanges(
  trx: Trx,
  tenant: TenantScope,
  repositoryId: string,
): Promise<{ changes: RepositoryChanges; at: Date } | undefined> {
  const row = await trx
    .selectFrom('session_repositories')
    .select(['changes', 'changes_at'])
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', repositoryId)
    .executeTakeFirst();
  return row?.changes && row.changes_at ? { changes: row.changes, at: row.changes_at } : undefined;
}

/** After a clone there is nothing to report yet, and the report of an earlier machine is about files that are gone. */
export async function clearRepositoryChanges(
  trx: Trx,
  tenant: TenantScope,
  repositoryId: string,
): Promise<void> {
  await trx
    .updateTable('session_repositories')
    .set({ changes: null, changes_at: null })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', repositoryId)
    .execute();
}

/** Keeps a report, with where the machine is now. */
export async function setRepositoryChanges(
  trx: Trx,
  tenant: TenantScope,
  repositoryId: string,
  { changes, now }: { changes: RepositoryChanges; now: Date },
): Promise<void> {
  await trx
    .updateTable('session_repositories')
    .set({
      changes: toJson(changes),
      changes_at: now,
      branch: changes.branch,
      commit_sha: changes.commit,
      updated_at: now,
    })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', repositoryId)
    .execute();
}

/**
 * Before the host is asked to open a pull request. False when somebody else asked after `since`, so that
 * a request that got lost does not block the next one for long.
 */
export async function claimPullRequest(
  trx: Trx,
  tenant: TenantScope,
  repositoryId: string,
  { since, now }: { since: Date; now: Date },
): Promise<boolean> {
  const { numUpdatedRows } = await trx
    .updateTable('session_repositories')
    .set({ pull_request_asked_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', repositoryId)
    .where((eb) => eb.or([eb('pull_request_asked_at', 'is', null), eb('pull_request_asked_at', '<=', since)]))
    .executeTakeFirst();
  return numUpdatedRows > 0n;
}

/** The host answered, whatever it said. */
export async function releasePullRequest(trx: Trx, tenant: TenantScope, repositoryId: string): Promise<void> {
  await trx
    .updateTable('session_repositories')
    .set({ pull_request_asked_at: null })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', repositoryId)
    .execute();
}

/** Something that a person asked of the repository on a machine. */
export interface StoredRepositoryOperation {
  id: string;
  sessionId: string;
  /** Null for one from before a session could have several. */
  repositoryId: string | null;
  machineId: string;
  requestedBy: string;
  via: { kind: 'api_token' | 'webhook'; id: string } | null;
  action: RepositoryTask;
  author: CommitAuthor | null;
  createdAt: Date;
  expiresAt: Date;
  outcome: RepositoryOutcome | null;
}

const toOperation = (row: Selectable<Database['repository_operations']>): StoredRepositoryOperation => ({
  id: row.id,
  sessionId: row.session_id,
  repositoryId: row.repository_id,
  machineId: row.session_vm_id,
  requestedBy: row.requested_by,
  via: row.via,
  action: row.action,
  author: row.author,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  outcome: row.outcome,
});

/** Also deletes the diffs of the session that were asked for earlier: they hold content of files. */
export async function createRepositoryOperation(
  trx: Trx,
  ctx: TenantContext,
  input: Pick<
    StoredRepositoryOperation,
    'sessionId' | 'repositoryId' | 'machineId' | 'via' | 'action' | 'author' | 'expiresAt'
  > & {
    now: Date;
  },
): Promise<StoredRepositoryOperation> {
  await trx
    .deleteFrom('repository_operations')
    .where('organization_id', '=', ctx.organizationId)
    .where('session_id', '=', input.sessionId)
    .where(sql<string>`action->>'kind'`, '=', 'diff')
    .where('expires_at', '<=', input.now)
    .execute();
  const row = await trx
    .insertInto('repository_operations')
    .values({
      id: newId(),
      organization_id: ctx.organizationId,
      session_id: input.sessionId,
      repository_id: input.repositoryId,
      session_vm_id: input.machineId,
      requested_by: ctx.userId,
      via: input.via && toJson(input.via),
      action: toJson(input.action),
      author: input.author && toJson(input.author),
      created_at: input.now,
      expires_at: input.expiresAt,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  return toOperation(row);
}

export async function getRepositoryOperation(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, operationId }: { sessionId: string; operationId: string },
): Promise<StoredRepositoryOperation | undefined> {
  const row = await trx
    .selectFrom('repository_operations')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('id', '=', operationId)
    .executeTakeFirst();
  return row && toOperation(row);
}

/** Operations of a session that may still get an answer. */
export async function listOpenRepositoryOperations(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, now }: { sessionId: string; now: Date },
): Promise<StoredRepositoryOperation[]> {
  const rows = await trx
    .selectFrom('repository_operations')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('outcome', 'is', null)
    .where('expires_at', '>', now)
    .orderBy('id')
    .execute();
  return rows.map(toOperation);
}

/** What this machine has not been asked yet, oldest first. Each is returned once. */
export async function takeRepositoryOperations(
  trx: Trx,
  { organizationId, machineId }: RuntimeBinding,
  now: Date,
): Promise<StoredRepositoryOperation[]> {
  const due = await trx
    .selectFrom('repository_operations')
    .select('id')
    .where('organization_id', '=', organizationId)
    .where('session_vm_id', '=', machineId)
    .where('sent_at', 'is', null)
    .where('expires_at', '>', now)
    .orderBy('id')
    .forUpdate()
    .skipLocked()
    .execute();
  if (due.length === 0) return [];
  const rows = await trx
    .updateTable('repository_operations')
    .set({ sent_at: now })
    .where('organization_id', '=', organizationId)
    .where(
      'id',
      'in',
      due.map(({ id }) => id),
    )
    .returningAll()
    .execute();
  return rows.map(toOperation).sort((a, b) => a.id.localeCompare(b.id));
}

/** Undefined when this machine was not asked, or answered before. */
export async function finishRepositoryOperation(
  trx: Trx,
  { organizationId, machineId }: RuntimeBinding,
  { operationId, outcome, now }: { operationId: string; outcome: RepositoryOutcome; now: Date },
): Promise<StoredRepositoryOperation | undefined> {
  const row = await trx
    .updateTable('repository_operations')
    .set({ outcome: toJson(outcome), ended_at: now })
    .where('organization_id', '=', organizationId)
    .where('session_vm_id', '=', machineId)
    .where('id', '=', operationId)
    .where('sent_at', 'is not', null)
    .where('outcome', 'is', null)
    .returningAll()
    .executeTakeFirst();
  return row && toOperation(row);
}
