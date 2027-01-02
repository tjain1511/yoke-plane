import type { ControlFrame, EnvironmentSet, UnavailableResource } from '@yoke/contracts';
import {
  appendAudit,
  getOrganizationSlug,
  listAwsSignIns,
  releaseMachineLeases,
  type RuntimeBinding,
  updateMachine,
  withTenant,
} from '@yoke/db';
import type { EffectiveSecrets } from '@yoke/domain';
import type { FastifyBaseLogger } from 'fastify';
import { gitHostOf } from '../git-hosts.ts';
import {
  githubVariables,
  type GithubTokenPlan,
  type GithubTokenRead,
  planGithubToken,
  readGithubToken,
} from '../github-token.ts';
import { connectionError, planSecrets, readSecrets, type SecretsPlan } from '../session-secrets.ts';
import type { RuntimeDeps } from './connection.ts';
import { machineAccess } from './machine-access.ts';

type Variable = EnvironmentSet['variables'][number];
type Content = Omit<EnvironmentSet, 'type' | 'revision'>;

/** Values that end are replaced this long before, or after two thirds of a life that is shorter. */
const MARGIN_MS = 2 * 60_000;
/** How often something is read again that does not say how long it is good for, such as a field of a Vault. */
const READ_AGAIN_MS = 15 * 60_000;
/** After something did not work, doubled each time. */
/** So many failures in a row, about seven minutes, and a source that does not answer gives nothing any more. */
const KEPT_FAILURES = 4;
const RETRY_MS = { first: 30_000, last: 10 * 60_000 };
/** Nothing is read again sooner than this, whatever it says about its end. */
const SOONEST_MS = 20_000;

/** What the machine may have now, before anything is read. */
interface Plan {
  key: string;
  secrets: SecretsPlan | null;
  github: GithubTokenPlan;
  /** Where somebody can sign in again. */
  pages: { connections: string; git: string };
}
interface Delivered {
  key: string;
  /** The part of the key that is about connections. */
  secretsKey: string | undefined;
  content: Content;
  /** Names and where they come from, for the audit log. */
  about: string;
  /** By source; the GitHub connection is `github`. */
  from: ReadonlyMap<string, string>;
  /** All connections that work for the machine. */
  sources: readonly string[];
  refreshAt: number;
  failures: number;
}

const GITHUB = 'github';
/** Of a machine that may have nothing. */
const NO_KEY = 'none';
const NOTHING: Delivered = {
  key: NO_KEY,
  secretsKey: undefined,
  content: { variables: [], aws: null, git: null, notices: [] },
  about: '[]',
  from: new Map(),
  sources: [],
  refreshAt: Infinity,
  failures: 0,
};

/** Where AWS programs on the machine get keys, also while the sign-in for them has lapsed: they say why. */
function awsOf(secrets: SecretsPlan | null): Content['aws'] {
  const source = secrets?.used.find(({ id }) => id === secrets.effective.awsSourceId);
  if (source?.config.kind !== 'aws_role' && source?.config.kind !== 'aws_sso') return null;
  return { region: source.config.region };
}

const noticeFor = ({ name, code, reason }: UnavailableResource, page: string): string =>
  `${connectionError(name, reason)}${code === 'sign_in_required' ? ` Sign in again: ${page}` : ''}`;

/**
 * Keeps the values of a session on its whole machine as they should be (ADR 0057): delivers them when its
 * runtime connects, replaces them before they end, and takes them away as soon as the session may not have
 * them. Everything that allows them is looked up anew each time. They are only in the memory of this process
 * and in the frame.
 */
export class MachineEnvironment {
  readonly #deps: RuntimeDeps;
  readonly #binding: RuntimeBinding;
  readonly #send: (frame: ControlFrame) => Promise<boolean>;
  readonly #log: FastifyBaseLogger;
  #revision = 0;
  /** The last revision, if it had nothing in it. Once the runtime has it, the machine holds no value. */
  #emptyRevision: number | undefined;
  #delivered: Delivered | undefined;
  #running = false;
  #again = false;
  #closed = false;

  constructor(
    deps: RuntimeDeps,
    binding: RuntimeBinding,
    send: (frame: ControlFrame) => Promise<boolean>,
    log: FastifyBaseLogger,
  ) {
    this.#deps = deps;
    this.#binding = binding;
    this.#send = send;
    this.#log = log;
  }

  /** Something may have changed, or is due. */
  sync(): void {
    this.#again = true;
    if (!this.#running) void this.#run();
  }

  close(): void {
    this.#closed = true;
    this.#delivered = undefined;
  }

  /** The runtime has put a revision in place. */
  async applied(revision: number): Promise<void> {
    if (revision !== this.#emptyRevision) return;
    const { db } = this.#deps;
    const binding = this.#binding;
    await withTenant(db, binding, (trx) =>
      updateMachine(trx, binding, binding.machineId, { environmentAt: null }),
    );
  }

  async #run(): Promise<void> {
    this.#running = true;
    try {
      while (this.#again && !this.#closed) {
        this.#again = false;
        await this.#syncOnce();
      }
    } catch (error) {
      // The next poll tries again.
      this.#log.error({ err: error }, 'could not bring the values of the session to its machine');
    } finally {
      this.#running = false;
    }
  }

  async #syncOnce(): Promise<void> {
    const before = this.#delivered;
    const now = this.#deps.clock.now().getTime();
    const known = before && now < before.refreshAt ? before : undefined;
    let plan = await this.#plan(known?.secretsKey);
    if (known?.key === (plan?.key ?? NO_KEY)) return;
    // Credentials are only opened when they are needed.
    if (known?.secretsKey !== undefined && plan?.secrets?.key === known.secretsKey) plan = await this.#plan();
    const next = plan ? await this.#read(plan, before) : NOTHING;
    if (this.#closed) return;
    const isSame = before && JSON.stringify(before.content) === JSON.stringify(next.content);
    if (!isSame) await this.#deliver(before, next);
    this.#delivered = next;
  }

  /** `readKey`: what was read for the same connections is still good. */
  #plan(readKey?: string): Promise<Plan | null> {
    const { db, clock, config } = this.#deps;
    const binding = this.#binding;
    return withTenant(db, binding, async (trx) => {
      const access = await machineAccess(trx, this.#deps, binding);
      if (!access) return null;
      const holder = { machineId: binding.machineId };
      const secrets = await planSecrets(trx, binding, this.#deps, {
        ...{ ...access, holder, purpose: 'machine' },
        ...(readKey !== undefined && { read: { key: readKey } }),
      });
      const effective: EffectiveSecrets | null = secrets?.effective ?? null;
      const github = await planGithubToken(trx, binding, { ...access, effective, now: clock.now() });
      const portals = new Set(
        secrets?.used.flatMap(({ id, config: { kind } }) => (kind === 'aws_sso' ? [id] : [])),
      );
      const signIns = (portals.size > 0 ? await listAwsSignIns(trx, binding) : [])
        .filter(({ sourceId }) => portals.has(sourceId))
        .map(({ id, status }) => [id, status]);
      const slug = await getOrganizationSlug(trx, binding);
      const page = (name: string) => new URL(`/o/${slug}/settings/${name}`, config.YOKE_PUBLIC_URL).href;
      return {
        key: JSON.stringify([secrets?.key ?? null, github.key, signIns]),
        secrets,
        github,
        pages: { connections: page('secrets'), git: page('git') },
      };
    });
  }

  async #read({ key, secrets, github, pages }: Plan, before: Delivered | undefined): Promise<Delivered> {
    const binding = this.#binding;
    const [read, token] = await Promise.all([
      secrets && readSecrets(this.#deps, binding, secrets),
      github.state === 'given' && github.account
        ? readGithubToken(this.#deps.git, binding, github.account, binding.sessionId)
        : null,
    ]);
    const now = this.#deps.clock.now().getTime();
    const values = new Map<string, Variable>();
    const from = new Map<string, string>();
    const notices: string[] = [];
    let failed = false;
    const give = (variable: Variable, source: string) => {
      values.set(variable.name, variable);
      from.set(variable.name, source);
    };
    /** A source that is down for a moment does not take away what still works. */
    const keep = (source: string) => {
      failed = true;
      if (before?.key !== key || before.failures >= KEPT_FAILURES) return;
      for (const variable of before.content.variables) {
        const isOver = variable.expiresAt !== null && Date.parse(variable.expiresAt) <= now;
        if (before.from.get(variable.name) === source && !isOver) give(variable, source);
      }
    };

    let refreshAt = Infinity;
    const until = (end: Date | null) => {
      if (!end) return;
      const left = end.getTime() - now;
      refreshAt = Math.min(refreshAt, now + Math.max(left - MARGIN_MS, (left * 2) / 3));
    };
    if (read?.ok && secrets) {
      for (const [name, { sourceId }] of secrets.effective.environment) {
        const value = read.environment[name];
        if (value === undefined) continue;
        const end = read.ends.get(sourceId) ?? null;
        give({ name, value, expiresAt: end?.toISOString() ?? null }, sourceId);
        until(end);
      }
      for (const lost of read.missing) {
        if (lost.code === 'unavailable') keep(lost.id);
        notices.push(noticeFor(lost, pages.connections));
      }
      // A typed-in value has a version, which is a part of the key.
      if (secrets.used.some(({ config: { kind } }) => kind !== 'static')) {
        refreshAt = Math.min(refreshAt, now + READ_AGAIN_MS);
      }
    }
    if (token?.ok) {
      const expiresAt = token.expiresAt?.toISOString() ?? null;
      for (const [name, value] of Object.entries(githubVariables(token.token))) {
        give({ name, value, expiresAt }, GITHUB);
      }
      until(token.expiresAt);
    } else if (token) {
      if (!token.ended) keep(GITHUB);
      else failed = true;
      notices.push(`GITHUB_TOKEN is not set: ${token.error}. Connect GitHub again: ${pages.git}`);
    }

    const failures = failed ? (before?.key === key ? before.failures : 0) + 1 : 0;
    if (failed) {
      const wait = Math.min(RETRY_MS.last, RETRY_MS.first * 2 ** Math.min(failures - 1, 10));
      refreshAt = Math.min(refreshAt, now + wait);
    }
    const sources = new Set([...from.values()].filter((id) => id !== GITHUB));
    if (read?.ok && read.aws && secrets?.effective.awsSourceId) sources.add(secrets.effective.awsSourceId);
    const content: Content = {
      variables: [...values.values()].sort((a, b) => (a.name < b.name ? -1 : 1)),
      aws: awsOf(secrets),
      git: values.has('GITHUB_TOKEN') && from.get('GITHUB_TOKEN') === GITHUB ? this.#gitAccess(token) : null,
      notices,
    };
    return {
      key,
      secretsKey: secrets?.key,
      content,
      from,
      sources: [...sources],
      about: JSON.stringify([...from].sort()),
      refreshAt: Math.max(refreshAt, now + SOONEST_MS),
      failures,
    };
  }

  /** So that git reaches what the token reaches, without an account of its own on the machine. */
  #gitAccess(token: GithubTokenRead | null): Content['git'] {
    const host = gitHostOf(this.#deps.config, 'github');
    const { username } = host.credential(token?.ok ? token.token : '', null);
    return { url: host.webUrl, username };
  }

  async #deliver(before: Delivered | undefined, next: Delivered): Promise<void> {
    const { db, clock } = this.#deps;
    const binding = this.#binding;
    const { machineId, sessionId, generation } = binding;
    const isEmpty = next.content.variables.length === 0;
    // Before they are sent: whoever pauses the machine has to know that they may be there.
    await withTenant(db, binding, async (trx) => {
      const now = clock.now();
      if (!isEmpty) await updateMachine(trx, binding, machineId, { environmentAt: now });
      await releaseMachineLeases(trx, binding, { machineId, keepSourceIds: next.sources, now });
      // Renewed values are no news. What was read for them is in the audit log already.
      if (next.about === (before?.about ?? '[]')) return;
      const names = (delivered: Delivered | undefined) => [...(delivered?.from.keys() ?? [])];
      await appendAudit(trx, binding, {
        at: now,
        actorUserId: null,
        actorKind: 'system',
        action: isEmpty ? 'machine_environment.remove' : 'machine_environment.deliver',
        targetType: 'machine',
        targetId: machineId,
        outcome: 'ok',
        detail: {
          sessionId,
          generation,
          variables: names(next),
          removed: names(before).filter((name) => !next.from.has(name)),
          sources: next.sources,
          githubToken: [...next.from.values()].includes(GITHUB),
        },
      });
    });
    const revision = ++this.#revision;
    this.#emptyRevision = isEmpty ? revision : undefined;
    const sent = await this.#send({ type: 'environment.set', revision, ...next.content });
    this.#log.info(
      { revision, variables: next.content.variables.length, sent },
      'values of the session sent to its machine',
    );
  }
}
