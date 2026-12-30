import type { CredentialsKind } from '@yoke/contracts';
import {
  appendAudit,
  createSecretLease,
  type Db,
  listSessionSecretBindings,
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
  type ResolvedSettings,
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
  /** Null when the source needs none. */
  credential?: string | null;
}

/** Which sources a turn needs, and what it takes to ask them. Holds credentials: keep it briefly. */
export interface SecretsPlan {
  /** The same for as long as the turn, its bindings and their sources are the same. */
  key: string;
  purpose: 'turn' | 'refresh';
  use: { projectId: string; sessionId: string; userId: string };
  turnId: string;
  effective: EffectiveSecrets;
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
    }
  /** A sentence that names the source. */
  | { ok: false; error: string }
);

/** Null when the session has no bindings. `read` is what the caller has already for this turn. */
export async function planSecrets(
  trx: Trx,
  tenant: TenantScope,
  { secrets, sources }: Pick<SecretsDeps, 'secrets' | 'sources'>,
  {
    session,
    turnId,
    purpose,
    settings,
    only,
    read,
  }: {
    session: { id: string; projectId: string; ownerUserId: string };
    turnId: string;
    purpose: SecretsPlan['purpose'];
    /** As they are now for the project and the owner of the session. */
    settings: ResolvedSettings;
    /** Leaves out the sources that are for something else. */
    only?: CredentialsKind;
    read?: SecretsRead | undefined;
  },
): Promise<SecretsPlan | null> {
  const bindings = await listSessionSecretBindings(trx, tenant, session);
  if (bindings.length === 0) return null;
  const effective = effectiveSecrets(bindings);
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
  const chosen = new Map(bindings.map(({ source }) => [source.id, source]));
  const maxSeconds = settings['connections.maxCredentialSeconds'].value;
  const requests = [...needed].flatMap(([id, fields]) => {
    const source = chosen.get(id);
    return source ? { source, turnId, fields, maxSeconds } : [];
  });

  const key = JSON.stringify([
    turnId,
    maxSeconds,
    settings['connections.enabledKinds'].value,
    settings['connections.allowPersonal'].value,
    bindings.map(({ id }) => id),
    requests.map(({ source: { id, version, disabledAt } }) => [id, version, disabledAt !== null]),
  ]);
  const { id: sessionId, projectId, ownerUserId: userId } = session;
  const use = { projectId, sessionId, userId };
  const plan: SecretsPlan = { key, purpose, use, turnId, effective, sources: [] };
  if (read?.key === key) return plan;
  for (const request of requests) {
    const problem = unavailable(request.source, settings);
    const known: SourceReading | undefined =
      problem === null ? sources.recent(request) : { ok: false, error: problem };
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
): string | null {
  return connectionProblem({ kind, disabled: disabledAt !== null, personal: ownerUserId !== null }, settings);
}

async function openCredential(
  trx: Trx,
  tenant: TenantScope,
  secrets: SecretStore,
  { turnId, purpose, use }: SecretsPlan,
  request: SourceRequest,
): Promise<PlannedSource> {
  const { source } = request;
  if (source.credentialSecretId === null) return { ...request, credential: null };
  try {
    const credential = await secrets.resolve(trx, tenant, source.credentialSecretId, {
      purpose: purpose === 'turn' ? 'turn' : 'turn.refresh',
      context: { sessionId: use.sessionId, turnId, secretSourceId: source.id },
    });
    return { ...request, credential };
  } catch (error) {
    if (!(error instanceof SecretUnavailableError)) throw error;
    return { ...request, reading: { ok: false, error: 'its stored credential cannot be read' } };
  }
}

/** Asks the sources of a plan, all at once. Call it with no transaction open. */
export async function readSecrets(
  { db, clock, secrets, sources: reader }: SecretsDeps,
  tenant: TenantScope,
  { key, purpose, turnId, use, effective, sources }: SecretsPlan,
): Promise<SecretsRead> {
  const { organizationId } = tenant;
  const readings = await Promise.all(
    sources.map(async ({ credential = null, reading, ...request }) => ({
      source: request.source,
      asked: reading === undefined,
      reading:
        reading ??
        (await reader.read(request, credential, { ...use, organizationId, sourceId: request.source.id })),
    })),
  );
  const asked = readings.filter((entry) => entry.asked);
  if (asked.length > 0) {
    await withTenant(db, tenant, async (trx) => {
      const now = clock.now();
      const worked = asked.flatMap(({ source, reading }) => (reading.ok ? source.id : []));
      await recordSecretSourceUse(trx, tenant, { ids: worked, now });
      for (const { source, reading } of asked) {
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
            turnId,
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
          turnId,
          secretId,
          expiresAt,
          now,
        });
      }
    });
  }

  const found = new Map<string, Extract<SourceReading, { ok: true }>>();
  let expiresAt: Date | null = null;
  for (const { source, reading } of readings) {
    if (!reading.ok) return { key, ok: false, error: unusable(source, reading.error) };
    found.set(source.id, reading);
    if (reading.expiresAt && (!expiresAt || reading.expiresAt < expiresAt)) expiresAt = reading.expiresAt;
  }
  const sourceOf = (id: string) => sources.find((planned) => planned.source.id === id)?.source;
  const environment: Record<string, string> = {};
  for (const [variable, { sourceId, field }] of effective.environment) {
    const reading = found.get(sourceId);
    // Left out by `only`.
    if (!reading) continue;
    const value = Object.hasOwn(reading.values, field) ? reading.values[field] : undefined;
    if (value === undefined) {
      return { key, ok: false, error: unusable(sourceOf(sourceId), `it has no field "${field}"`) };
    }
    environment[variable] = value;
  }
  const { awsSourceId } = effective;
  const aws = awsSourceId === null ? null : (found.get(awsSourceId)?.values ?? null);
  const awsConfig = awsSourceId === null ? undefined : sourceOf(awsSourceId)?.config;
  const awsRegion = awsConfig?.kind === 'aws_role' || awsConfig?.kind === 'aws_sso' ? awsConfig.region : null;
  return { key, ok: true, environment, aws, awsRegion, expiresAt };
}

const unusable = (source: SecretSourceRecord | undefined, why: string): string =>
  `The connection "${source?.name ?? ''}" cannot be used: ${why}.`;
