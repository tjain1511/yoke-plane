import type { GitBranch, GitHostKind, GitProblem, GitRepository, GitRepositoryList } from '@yoke/contracts';
import {
  getGitAccount,
  getGitApp,
  type GitAccount,
  InvalidCursorError,
  lockGitAccount,
  type TenantContext,
  type TenantScope,
  type Trx,
  updateGitAccount,
  withTenant,
} from '@yoke/db';
import {
  type GitCredential,
  type HostArchive,
  type HostFiles,
  type ReadFiles,
  type GitHost,
  type GitHostApp,
  type GitHostCheck,
  GitHostError,
  type HostPullRequest,
  type NewPullRequest,
} from '@yoke/git-hosts';
import { isExpired, type OAuthGrant, parseGrant } from '@yoke/oauth';
import { type SecretUse, SecretUnavailableError } from '@yoke/secrets';
import type { FastifyBaseLogger } from 'fastify';
import { auditUserAction, type UserAction } from './audit.ts';
import type { ApiDependencies } from './dependencies.ts';
import { gitHostOf, installationApp } from './git-hosts.ts';
import { needsReconnect } from './git-repositories.ts';

type Deps = Pick<ApiDependencies, 'db' | 'clock' | 'config' | 'secrets'>;

/** How long a list of repositories, or a credential for a machine, may be given again. */
const KEEP_LIST_MS = 60_000;
const KEEP_CREDENTIAL_MS = 10 * 60_000;
/** A credential is not given to a machine shortly before its end. */
const MARGIN_MS = 5 * 60_000;
/** A token that stays on a machine is renewed this long before its end. The one before ends with that. */
const EARLY_MS = 2 * 60_000;
const MAX_KEPT = 500;

/** Values that are kept in this process for a while, and nowhere else. */
class Kept<T> {
  readonly #entries = new Map<string, { value: T; until: number }>();
  get(key: string, now: Date): T | undefined {
    const entry = this.#entries.get(key);
    if (entry && entry.until > now.getTime()) return entry.value;
    this.#entries.delete(key);
    return undefined;
  }
  set(key: string, value: T, until: number): void {
    // The oldest entry goes.
    const [first] = this.#entries.keys();
    if (this.#entries.size >= MAX_KEPT && first !== undefined) this.#entries.delete(first);
    const entry = { value, until };
    this.#entries.set(key, entry);
    setTimeout(() => {
      if (this.#entries.get(key) === entry) this.#entries.delete(key);
    }, KEEP_CREDENTIAL_MS).unref();
  }
  delete(key: string): void {
    this.#entries.delete(key);
  }
}

/** The credential of an account, ready to be used. */
type Opened =
  | { auth: 'token'; token: string; expiresAt: Date | null }
  | { auth: 'app'; token: string; app: GitHostApp; expiresAt: Date | null };

const endOf = ({ expiresAt }: OAuthGrant): Date | null => (expiresAt === null ? null : new Date(expiresAt));

/** What a person authorized an App for, which is deleted here and still has to end at the host. */
export interface EndingGitGrant {
  accountId: string;
  host: GitHostKind;
  /** Null when it cannot be read any more. */
  opened: { app: GitHostApp; grant: OAuthGrant } | null;
}

/**
 * Uses the git accounts that people connected: renews what they authorized an App for, lists what they
 * reach, and gets credentials for machines. Callers check who may do that. No transaction is open while
 * a host is asked, except for the lock that lets one process at a time renew an account.
 */
export class GitAccounts {
  readonly #deps: Deps;
  readonly #lists = new Kept<Promise<{ items: GitRepository[]; truncated: boolean }>>();
  readonly #credentials = new Kept<GitCredential>();

  constructor(deps: Deps) {
    this.#deps = deps;
  }

  host(kind: GitHostKind): GitHost {
    return gitHostOf(this.#deps.config, kind);
  }

  /** The App of the organization, or else of the installation. */
  async app(
    trx: Trx,
    tenant: TenantScope,
    kind: GitHostKind,
    use: SecretUse,
  ): Promise<GitHostApp | undefined> {
    const own = await getGitApp(trx, tenant, kind);
    if (!own) return installationApp(this.#deps.config, kind);
    const { slug, clientId, clientSecretId } = own;
    try {
      const clientSecret = await this.#deps.secrets.resolve(trx, tenant, clientSecretId, use);
      return { slug, clientId, clientSecret };
    } catch (error) {
      if (error instanceof SecretUnavailableError) return undefined;
      throw error;
    }
  }

  // ---------------------------------------------------------------- Looking for repositories

  async repositories(
    tenant: TenantScope,
    account: GitAccount,
    {
      query = '',
      cursor,
      limit,
      isAllowed,
      fresh = false,
    }: {
      query?: string | undefined;
      cursor?: string | undefined;
      limit: number;
      isAllowed: (fullName: string) => boolean;
      /** Asks the host, whatever it said a moment ago. */
      fresh?: boolean | undefined;
    },
  ): Promise<GitRepositoryList> {
    const start = offsetOf(cursor);
    const { items, truncated } = await this.#listAll(tenant, account, fresh);
    const wanted = query.toLowerCase();
    const found = items.filter(
      ({ fullName }) => fullName.toLowerCase().includes(wanted) && isAllowed(fullName),
    );
    const host = this.host(account.host);
    // A token of a person also reads public repositories that no list has.
    const unlisted = truncated || account.auth === 'token';
    const isListed = found.some(({ fullName }) => fullName.toLowerCase() === wanted);
    // Also when others have a name like it.
    if (!isListed && start === 0 && unlisted && host.isRepositoryName(query) && isAllowed(query)) {
      const one = await this.repository(tenant, account, query);
      if (one && isAllowed(one.fullName) && !found.some(({ fullName }) => fullName === one.fullName)) {
        found.unshift(one);
      }
    }
    const shown = found.slice(start, start + limit);
    return {
      items: shown,
      nextCursor: found.length > start + limit ? String(start + limit) : null,
      truncated,
    };
  }

  /** One by its whole name, or by the name that it had before. Undefined when the account may not read it. */
  repository(tenant: TenantScope, account: GitAccount, fullName: string): Promise<GitRepository | undefined> {
    const host = this.host(account.host);
    return this.#asking(tenant, account, ({ token }) => host.getRepository(token, fullName));
  }

  /**
   * Tries an account, also one that the host refused before: what it lacks, and what it reaches. Remembers
   * when it ends, which somebody may have changed at the host.
   */
  async check(
    tenant: TenantScope,
    account: GitAccount,
    repository?: string,
  ): Promise<GitHostCheck & { repositories: { total: number; private: number; truncated: boolean } }> {
    const host = this.host(account.host);
    const { user, tried } = await this.#asking(
      tenant,
      account,
      async ({ token, auth }) => {
        const [user, tried] = await Promise.all([host.viewer(token), host.check(token, auth, repository)]);
        return { user, tried };
      },
      {},
      { again: true },
    );
    await withTenant(this.#deps.db, tenant, async (trx) => {
      const locked = await lockGitAccount(trx, tenant, account.id);
      if (locked?.account.secretId !== account.secretId) return;
      await updateGitAccount(trx, tenant, account.id, {
        // Of an App: when its sign-in ends, which the host does not say here.
        expiresAt: account.auth === 'token' ? user.tokenExpiresAt : account.expiresAt,
        reconnectRequiredAt: null,
      });
    });
    const { items, truncated } = await this.#listAll(tenant, account, true);
    return {
      repository: tried.repository,
      missing: [...new Set([...user.missing, ...tried.missing])],
      repositories: {
        total: items.length,
        private: items.filter((item) => item.private).length,
        truncated,
      },
    };
  }

  #listAll(tenant: TenantScope, account: GitAccount, fresh = false) {
    const now = this.#deps.clock.now();
    // Connecting again gives another credential, which may reach something else.
    const key = keyOf(account);
    const kept = fresh ? undefined : this.#lists.get(key, now);
    if (kept) return kept;
    const list = this.#asking(tenant, account, ({ token }) =>
      this.host(account.host).listRepositories(token, account.auth),
    );
    this.#lists.set(key, list, now.getTime() + KEEP_LIST_MS);
    list.catch(() => {
      this.#lists.delete(key);
    });
    return list;
  }

  async branches(
    tenant: TenantScope,
    account: GitAccount,
    {
      repository,
      query,
      cursor,
      limit,
    }: { repository: string; query?: string | undefined; cursor?: string | undefined; limit: number },
  ): Promise<{ items: GitBranch[]; nextCursor: string | null }> {
    const start = offsetOf(cursor);
    const page = Math.floor(start / limit) + 1;
    const { items, hasMore } = await this.#asking(tenant, account, ({ token }) =>
      this.host(account.host).listBranches(token, repository, { startsWith: query, page, limit }),
    );
    return { items, nextCursor: hasMore ? String(page * limit) : null };
  }

  // ---------------------------------------------------------------- Files

  /** Without an account only what everybody can read. */
  readFiles(
    tenant: TenantScope,
    { host: kind, account }: { host: GitHostKind; account: GitAccount | null },
    fullName: string,
    input: ReadFiles,
  ): Promise<HostFiles> {
    const host = this.host(kind);
    if (!account) return host.readFiles(null, fullName, input);
    return this.#asking(tenant, account, ({ token }) => host.readFiles(token, fullName, input));
  }

  /** All files of a commit. Without an account only what everybody can read. */
  readArchive(
    tenant: TenantScope,
    { host: kind, account }: { host: GitHostKind; account: GitAccount | null },
    fullName: string,
    ref: string | null,
  ): Promise<HostArchive> {
    const host = this.host(kind);
    if (!account) return host.readArchive(null, fullName, ref);
    return this.#asking(tenant, account, ({ token }) => host.readArchive(token, fullName, ref));
  }

  // ---------------------------------------------------------------- Pull requests

  /** Opens one as the person, or returns the open one for the same branches. */
  openPullRequest(
    tenant: TenantScope,
    account: GitAccount,
    fullName: string,
    input: NewPullRequest,
  ): Promise<{ pullRequest: HostPullRequest; created: boolean }> {
    const host = this.host(account.host);
    return this.#asking(tenant, account, ({ token }) => host.openPullRequest(token, fullName, input));
  }

  getPullRequest(
    tenant: TenantScope,
    account: GitAccount,
    fullName: string,
    number: number,
  ): Promise<HostPullRequest> {
    const host = this.host(account.host);
    return this.#asking(tenant, account, ({ token }) => host.getPullRequest(token, fullName, number));
  }

  // ---------------------------------------------------------------- Credentials for machines

  /**
   * What git on a machine gets for one repository. The last one is given again for a few minutes, unless
   * the host refused it (`fresh`). `minted` says that it is another one than before.
   */
  async credential(
    tenant: TenantScope,
    account: GitAccount,
    { sessionId, fullName, fresh }: { sessionId: string; fullName: string; fresh: boolean },
  ): Promise<{ credential: GitCredential; minted: boolean }> {
    const now = this.#deps.clock.now();
    const key = `${sessionId}:${fullName.toLowerCase()}:${keyOf(account)}`;
    const kept = fresh ? undefined : this.#credentials.get(key, now);
    if (kept) return { credential: kept, minted: false };
    const host = this.host(account.host);
    const credential = await this.#asking(
      tenant,
      account,
      async (opened) => {
        if (opened.auth === 'app') return host.scopedCredential(opened.app, opened.token, fullName);
        // The host may have refused the repository only, or the token itself.
        if (fresh) await host.viewer(opened.token);
        return host.credential(opened.token, opened.expiresAt);
      },
      { sessionId },
    );
    const end = credential.expiresAt ? credential.expiresAt.getTime() - MARGIN_MS : Infinity;
    this.#credentials.set(key, credential, Math.min(now.getTime() + KEEP_CREDENTIAL_MS, end));
    return { credential, minted: true };
  }

  /**
   * The token of the account itself, for `GITHUB_TOKEN`: what the person may do through this connection, and
   * never what renews it. The host is asked only when it has to be renewed.
   */
  async token(
    tenant: TenantScope,
    account: GitAccount,
    { sessionId }: { sessionId: string },
  ): Promise<{ token: string; expiresAt: Date | null }> {
    const { token, expiresAt } = await this.#open(tenant, account, { sessionId }, { earlyMs: EARLY_MS });
    return { token, expiresAt };
  }

  // ---------------------------------------------------------------- Tokens

  /**
   * Asks the host as the person. A token of the App that the host refuses is renewed once; when that
   * does not help either, the account has to be connected again.
   */
  async #asking<T>(
    tenant: TenantScope,
    account: GitAccount,
    ask: (opened: Opened) => Promise<T>,
    context: Record<string, string> = {},
    { again = false }: { again?: boolean } = {},
  ): Promise<T> {
    const refused = (error: unknown) => error instanceof GitHostError && error.problem === 'token_refused';
    const opened = await this.#open(tenant, account, context, { again });
    try {
      return await ask(opened);
    } catch (error) {
      if (!refused(error)) throw error;
    }
    try {
      if (opened.auth === 'app') {
        return await ask(await this.#open(tenant, account, context, { refused: opened.token }));
      }
    } catch (error) {
      if (!refused(error)) throw error;
    }
    await this.#requireReconnect(tenant, account);
    throw reconnect(this.host(account.host));
  }

  /**
   * The credential of an account. A token of the App that is over, or equal to `refused`, is renewed. With
   * `again` also one that the host did not take before.
   */
  async #open(
    tenant: TenantScope,
    { id: accountId, host: kind }: GitAccount,
    context: Record<string, string>,
    {
      refused,
      again = false,
      earlyMs = 0,
    }: { refused?: string; again?: boolean; /** Renews one that ends this soon. */ earlyMs?: number } = {},
  ): Promise<Opened> {
    const { db, clock, secrets } = this.#deps;
    const host = this.host(kind);
    const use: SecretUse = { purpose: 'git_account', context: { accountId, ...context } };
    const read = async (
      trx: Trx,
      account: GitAccount,
    ): Promise<{ opened: Opened } | { opened: undefined; app: GitHostApp; grant: OAuthGrant }> => {
      let value: string;
      try {
        value = await secrets.resolve(trx, tenant, account.secretId, use);
      } catch (error) {
        if (error instanceof SecretUnavailableError) throw reconnect(host);
        throw error;
      }
      if (account.auth === 'token') {
        return { opened: { auth: 'token', token: value, expiresAt: account.expiresAt } };
      }
      const grant = parseGrant(value);
      const app = await this.app(trx, tenant, kind, use);
      if (!app) throw new GitHostError('app_required', `there is no App for ${host.name} any more`);
      if (grant?.clientId !== app.clientId) throw reconnect(host);
      const soon = new Date(clock.now().getTime() + earlyMs);
      if (isExpired(grant, soon) || grant.accessToken === refused) {
        return { opened: undefined, app, grant };
      }
      return { opened: { auth: 'app', token: grant.accessToken, app, expiresAt: endOf(grant) } };
    };

    const first = await withTenant(db, tenant, async (trx) => {
      const account = await getGitAccount(trx, tenant, accountId);
      if (!account || account.revokedAt) throw reconnect(host);
      if (!again && needsReconnect(account, clock.now())) throw reconnect(host);
      return read(trx, account);
    });
    if (first.opened) return first.opened;

    // The host takes a refresh token once, so only one process may use it. It answers within seconds.
    const outcome = await withTenant(db, tenant, async (trx): Promise<Opened | 'refused'> => {
      const locked = await lockGitAccount(trx, tenant, accountId);
      if (!locked) throw reconnect(host);
      const current = await read(trx, locked.account);
      if (current.opened) return current.opened;
      const { app, grant } = current;
      try {
        const next = await host.refresh(app, grant, clock.now());
        await secrets.rotate(trx, tenant, locked.account.secretId, JSON.stringify(next));
        const expiresAt = next.refreshExpiresAt === undefined ? null : new Date(next.refreshExpiresAt);
        await updateGitAccount(trx, tenant, accountId, { expiresAt, reconnectRequiredAt: null });
        return { auth: 'app', token: next.accessToken, app, expiresAt: endOf(next) };
      } catch (error) {
        if (!(error instanceof GitHostError) || error.problem !== 'token_refused') throw error;
        await updateGitAccount(trx, tenant, accountId, { reconnectRequiredAt: clock.now() });
        return 'refused';
      }
    });
    if (outcome === 'refused') throw reconnect(host);
    return outcome;
  }

  /** Unless it was connected again meanwhile. */
  #requireReconnect(tenant: TenantScope, { id, secretId }: GitAccount): Promise<void> {
    const { db, clock } = this.#deps;
    return withTenant(db, tenant, async (trx) => {
      const locked = await lockGitAccount(trx, tenant, id);
      if (locked?.account.secretId !== secretId) return;
      await updateGitAccount(trx, tenant, id, { reconnectRequiredAt: clock.now() });
    });
  }

  // ---------------------------------------------------------------- Disconnecting

  /** Reads what accounts authorized, for `endGrants`. Call it before their secrets are revoked. */
  async takeGrants(trx: Trx, ctx: TenantContext, accounts: readonly GitAccount[]): Promise<EndingGitGrant[]> {
    const ending: EndingGitGrant[] = [];
    for (const { id: accountId, host, auth, secretId } of accounts) {
      // The platform cannot end a token that somebody made themselves.
      if (auth !== 'app') continue;
      const use = { purpose: 'git_disconnect', userId: ctx.userId, context: { accountId } };
      try {
        const grant = parseGrant(await this.#deps.secrets.resolve(trx, ctx, secretId, use));
        const app = await this.app(trx, ctx, host, use);
        const usable = grant && app?.clientId === grant.clientId;
        ending.push({ accountId, host, opened: usable ? { app, grant } : null });
      } catch (error) {
        if (!(error instanceof SecretUnavailableError)) throw error;
        ending.push({ accountId, host, opened: null });
      }
    }
    return ending;
  }

  /**
   * Ends what deleted accounts authorized at their hosts, and with it every token that machines still
   * have. Call it after the transaction that deleted them: what is gone here stays gone whatever happens
   * there.
   */
  async endGrants(
    who: Pick<UserAction, 'organizationId' | 'userId' | 'via'>,
    grants: readonly EndingGitGrant[],
    log: FastifyBaseLogger,
  ): Promise<void> {
    const { db, clock } = this.#deps;
    await Promise.all(
      grants.map(async ({ accountId, host: kind, opened }) => {
        const host = this.host(kind);
        let ended = false;
        try {
          if (opened) {
            const { app, grant } = opened;
            const live = isExpired(grant, clock.now()) ? await host.refresh(app, grant, clock.now()) : grant;
            await host.endGrant(app, live.accessToken);
            ended = true;
          }
        } catch (error) {
          if (!(error instanceof GitHostError)) throw error;
          log.warn({ accountId, problem: error.message }, 'a git account could not be ended at its host');
        }
        await auditUserAction(db, clock, {
          ...who,
          action: 'git_account.end_grant',
          target: { type: 'git_account', id: accountId },
          outcome: ended ? 'ok' : 'failed',
        });
      }),
    );
  }
}

const reconnect = (host: GitHost): GitHostError =>
  new GitHostError(ACCOUNT_REFUSED, `the ${host.name} account has to be connected again`);
const ACCOUNT_REFUSED: GitProblem = 'token_refused';

const keyOf = ({ id, secretId, connectedAt }: GitAccount): string =>
  `${id}:${secretId}:${String(connectedAt.getTime())}`;

function offsetOf(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (!/^\d{1,7}$/.test(cursor)) throw new InvalidCursorError();
  return Number(cursor);
}
