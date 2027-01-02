import type { CredentialsKind, ResourceRef, UnavailableResource } from '@yoke/contracts';
import {
  appendAudit,
  createSecretLease,
  type Db,
  listSessionSecretBindings,
  recordSecretSourceFailure,
  recordSecretSourceUse,
  type SecretSourceRecord,
  type TenantScope,
  type Trx,
  withTenant,
} from '@yoke/db';
import {
  type Clock,
  connectionProblem,
  effectiveSecrets,
  type EffectiveSecrets,
  type Problem,
  type ResolvedSettings,
  sessionsNeed,
} from '@yoke/domain';
import { type SecretStore, SecretUnavailableError } from '@yoke/secrets';
import { AWS_FIELDS } from '@yoke/secrets/sources';
import type { SourceReader, SourceReading, SourceRequest } from './source-reader.ts';

interface SecretsDeps {
  db: Db;
  clock: Clock;
  secrets: SecretStore;
  sources: SourceReader;
}

interface PlannedSource extends SourceRequest {
  /** Known already, so nobody has to ask the source. */
  reading?: SourceReading;
  /** Without it the turn does not start. Never for a machine, which does without. */
  required: boolean;
  /** Null when the source needs none. */
  credential?: string | null;
}

/** What the values are for: a turn, or everything on a machine. */
export type SecretsHolder = { turnId: string } | { machineId: string };
const idOf = (holder: SecretsHolder) => ('turnId' in holder ? holder.turnId : holder.machineId);

/** Which sources a turn or a machine needs, and what it takes to ask them. Holds credentials: keep it briefly. */
export interface SecretsPlan {
  /** The same for as long as the holder, its bindings and their sources are the same. */
  key: string;
  purpose: 'turn' | 'refresh' | 'machine';
  use: { projectId: string; sessionId: string; userId: string };
  holder: SecretsHolder;
  effective: EffectiveSecrets;
  /** Everything that it takes, also what the caller has read already. */
  used: readonly SecretSourceRecord[];
  sources: PlannedSource[];
}

export type SecretsRead = { key: string } & (
  | {
      ok: true;
      environment: Record<string, string>;
      /** The keys for AWS SDKs. */
      aws: Record<string, string> | null;
      /** Where AWS SDKs work when nobody says so. */
      awsRegion: string | null;
      /** When the first of them ends. */
      expiresAt: Date | null;
      /** The same for each source that works. */
      ends: ReadonlyMap<string, Date | null>;
      /** Connections that do not work, and give nothing. */
      missing: UnavailableResource[];
      working: ResourceRef[];
    }
  /** A sentence that names the connection that sessions need. */
  | { ok: false; error: string }
);

const isAws = ({ config: { kind } }: SecretSourceRecord) => kind === 'aws_role' || kind === 'aws_sso';

/** Null when the session has no bindings. `read` is what the caller has already for this holder. */
export async function planSecrets(
  trx: Trx,
  tenant: TenantScope,
  { secrets, sources }: Pick<SecretsDeps, 'secrets' | 'sources'>,
  {
    session,
    holder,
    purpose,
    settings,
    only,
    read,
  }: {
    session: { id: string; projectId: string; ownerUserId: string };
    holder: SecretsHolder;
    purpose: SecretsPlan['purpose'];
    /** As they are now for the project and the owner of the session. */
    settings: ResolvedSettings;
    /** Leaves out the sources that are for something else. */
    only?: CredentialsKind;
    read?: Pick<SecretsRead, 'key'> | undefined;
  },
): Promise<SecretsPlan | null> {
  const bindings = await listSessionSecretBindings(trx, tenant, session);
  if (bindings.length === 0) return null;
  const chosen = new Map(bindings.map(({ source }) => [source.id, source]));
  const effective = effectiveSecrets(bindings);
  if ('machineId' in holder && effective.awsSourceId === null) {
    // Programs that run for long get keys that stay current, also where only plain variables were asked for.
    const ids = [...effective.environment.values()].map(({ sourceId }) => sourceId);
    effective.awsSourceId =
      ids.find((id) => {
        const source = chosen.get(id);
        return source !== undefined && isAws(source);
      }) ?? null;
  }
  const needed = new Map<string, Set<string>>();
  const need = (sourceId: string, ...fields: string[]) => {
    const known = needed.get(sourceId) ?? new Set();
    for (const field of fields) known.add(field);
    needed.set(sourceId, known);
  };
  if (only !== 'aws') {
    for (const { sourceId, field } of effective.environment.values()) need(sourceId, field);
  }
  if (only !== 'environment' && effective.awsSourceId !== null) need(effective.awsSourceId, ...AWS_FIELDS);
  const maxSeconds = settings['connections.maxCredentialSeconds'].value;
  const requests = [...needed].flatMap(([id, fields]) => {
    const source = chosen.get(id);
    return source ? { source, holder: idOf(holder), fields, maxSeconds } : [];
  });

  const key = JSON.stringify([
    idOf(holder),
    maxSeconds,
    settings['connections.enabledKinds'].value,
    settings['connections.allowPersonal'].value,
    settings['connections.whenUnavailable'].value,
    bindings.map(({ id }) => id),
    requests.map(({ source: { id, version, disabledAt, required } }) => [
      id,
      version,
      disabledAt !== null,
      required,
    ]),
  ]);
  const { id: sessionId, projectId, ownerUserId: userId } = session;
  const use = { projectId, sessionId, userId };
  const plan: SecretsPlan = {
    key,
    purpose,
    use,
    holder,
    effective,
    used: requests.map(({ source }) => source),
    sources: [],
  };
  if (read?.key === key) return plan;
  for (const asked of requests) {
    const request = { ...asked, required: 'turnId' in holder && sessionsNeed(asked.source, settings) };
    const problem = unavailable(request.source, settings);
    const known: SourceReading | undefined =
      problem === null ? sources.recent(request) : { ok: false, error: problem.reason, code: problem.code };
    plan.sources.push(
      known ? { ...request, reading: known } : await openCredential(trx, tenant, secrets, plan, request),
    );
  }
  return plan;
}

/** Why the source gives nothing now, whatever it would answer, or null. */
export function unavailable(
  {
    config: { kind },
    disabledAt,
    ownerUserId,
  }: Pick<SecretSourceRecord, 'config' | 'disabledAt' | 'ownerUserId'>,
  settings: ResolvedSettings,
): Problem | null {
  return connectionProblem({ kind, disabled: disabledAt !== null, personal: ownerUserId !== null }, settings);
}

async function openCredential(
  trx: Trx,
  tenant: TenantScope,
  secrets: SecretStore,
  { holder, purpose, use }: SecretsPlan,
  request: SourceRequest & { required: boolean },
): Promise<PlannedSource> {
  const { source } = request;
  if (source.credentialSecretId === null) return { ...request, credential: null };
  try {
    const credential = await secrets.resolve(trx, tenant, source.credentialSecretId, {
      purpose: purpose === 'refresh' && 'turnId' in holder ? 'turn.refresh' : purpose,
      context: { sessionId: use.sessionId, ...holder, secretSourceId: source.id },
    });
    return { ...request, credential };
  } catch (error) {
    if (!(error instanceof SecretUnavailableError)) throw error;
    return {
      ...request,
      reading: { ok: false, error: 'its stored credential cannot be read', code: 'unavailable' },
    };
  }
}

/**
 * Asks the sources of a plan, all at once. One that does not work gives nothing at all, not even those of its
 * variables that another connection has too: a program must not take one thing for the other. Call it with no
 * transaction open.
 */
export async function readSecrets(
  { db, clock, secrets, sources: reader }: SecretsDeps,
  tenant: TenantScope,
  { key, purpose, holder, use, effective, sources }: SecretsPlan,
): Promise<SecretsRead> {
  const { organizationId } = tenant;
  const readings = await Promise.all(
    sources.map(async ({ credential = null, reading, required, ...request }) => ({
      source: request.source,
      fields: request.fields,
      required,
      asked: reading === undefined,
      reading:
        reading ??
        (await reader.read(request, credential, { ...use, organizationId, sourceId: request.source.id })),
    })),
  );
  const problems = new Map<string, Problem>();
  for (const { source, reading, fields } of readings) {
    if (!reading.ok) problems.set(source.id, { code: reading.code, reason: reading.error });
    else {
      const absent = [...effective.environment.values()].find(
        ({ sourceId, field }) =>
          sourceId === source.id && fields.has(field) && !Object.hasOwn(reading.values, field),
      )?.field;
      if (absent === undefined) continue;
      problems.set(source.id, { code: 'unavailable', reason: `it has no field "${absent}"` });
    }
  }
  /** What somebody turned off does not fail. */
  const failureOf = ({ source }: (typeof readings)[number]) => {
    const problem = problems.get(source.id);
    return problem?.code === 'unavailable' || problem?.code === 'sign_in_required' ? problem : undefined;
  };
  // In one order, so that two turns never wait for each other.
  const noted = readings
    .filter((entry) => entry.asked || failureOf(entry))
    .sort((a, b) => (a.source.id < b.source.id ? -1 : 1));
  if (noted.length > 0) {
    await withTenant(db, tenant, async (trx) => {
      const now = clock.now();
      for (const entry of noted) {
        const { source, reading } = entry;
        const problem = failureOf(entry);
        if (problem) await recordSecretSourceFailure(trx, tenant, { id: source.id, ...problem, now });
        if (!entry.asked) continue;
        if (!problem) await recordSecretSourceUse(trx, tenant, { ids: [source.id], now });
        await appendAudit(trx, tenant, {
          at: now,
          actorUserId: null,
          actorKind: 'system',
          action: 'secret_source.resolve',
          targetType: 'secret_source',
          targetId: source.id,
          outcome: reading.ok ? 'ok' : 'failed',
          detail: {
            sessionId: use.sessionId,
            ...holder,
            purpose,
            version: source.version,
            ...(reading.ok
              ? { expiresAt: reading.expiresAt?.toISOString() ?? null }
              : { reason: reading.error }),
          },
        });
        if (!reading.ok || !reading.endings || reading.endings.length === 0) continue;
        const { expiresAt, endings } = reading;
        const secretId = await secrets.put(trx, tenant, {
          kind: 'secret_lease',
          name: source.name,
          value: JSON.stringify(endings),
        });
        const { sessionId } = use;
        await createSecretLease(trx, tenant, {
          sourceId: source.id,
          sessionId,
          holder,
          secretId,
          expiresAt,
          now,
        });
      }
    });
  }

  const found = new Map<string, Extract<SourceReading, { ok: true }>>();
  const missing: UnavailableResource[] = [];
  const working: ResourceRef[] = [];
  const ends = new Map<string, Date | null>();
  let expiresAt: Date | null = null;
  for (const { source, reading, required } of readings) {
    const problem = problems.get(source.id);
    const resource = { kind: 'connection', id: source.id, name: source.name } as const;
    if (problem && required) return { key, ok: false, error: connectionError(source.name, problem.reason) };
    if (problem) missing.push({ ...resource, ...problem });
    if (problem || !reading.ok) continue;
    working.push(resource);
    found.set(source.id, reading);
    ends.set(source.id, reading.expiresAt);
    if (reading.expiresAt && (!expiresAt || reading.expiresAt < expiresAt)) expiresAt = reading.expiresAt;
  }
  const environment: Record<string, string> = {};
  for (const [variable, { sourceId, field }] of effective.environment) {
    const reading = found.get(sourceId);
    // Left out by `only`, or missing.
    const value = reading?.values[field];
    if (value !== undefined) environment[variable] = value;
  }
  const { awsSourceId } = effective;
  const aws = awsSourceId === null ? null : (found.get(awsSourceId)?.values ?? null);
  const awsConfig =
    aws === null ? undefined : sources.find(({ source }) => source.id === awsSourceId)?.source.config;
  const awsRegion = awsConfig?.kind === 'aws_role' || awsConfig?.kind === 'aws_sso' ? awsConfig.region : null;
  return { key, ok: true, environment, aws, awsRegion, expiresAt, ends, missing, working };
}

/** The web app finds the name in it, to lead there. */
export const connectionError = (name: string, why: string): string =>
  `The connection "${name}" cannot be used: ${why}.`;
