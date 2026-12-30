import type { CredentialsKind } from '@yoke/contracts';
import {
  appendAudit,
  type Db,
  listSessionSecretBindings,
  type SecretSourceRecord,
  type TenantScope,
  type Trx,
  withTenant,
} from '@yoke/db';
import { type Clock, effectiveSecrets, type EffectiveSecrets } from '@yoke/domain';
import { type SecretStore, SecretUnavailableError } from '@yoke/secrets';
import type { SourceReader, SourceReading } from './source-reader.ts';

interface SecretsDeps {
  db: Db;
  clock: Clock;
  secrets: SecretStore;
  sources: SourceReader;
}

interface PlannedSource {
  source: SecretSourceRecord;
  /** Known already, so nobody has to ask the source. */
  reading?: SourceReading;
  credential?: string;
}

/** Which sources a turn needs, and what it takes to ask them. Holds credentials: keep it briefly. */
export interface SecretsPlan {
  /** The same for as long as the turn, its bindings and their sources are the same. */
  key: string;
  purpose: 'turn' | 'refresh';
  use: { sessionId: string; userId: string };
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
    only,
    read,
  }: {
    session: { id: string; projectId: string; ownerUserId: string };
    turnId: string;
    purpose: SecretsPlan['purpose'];
    /** Leaves out the sources that are for something else. */
    only?: CredentialsKind;
    read?: SecretsRead | undefined;
  },
): Promise<SecretsPlan | null> {
  const bindings = await listSessionSecretBindings(trx, tenant, session);
  if (bindings.length === 0) return null;
  const effective = effectiveSecrets(bindings);
  const needed = new Set<string>();
  if (only !== 'aws') for (const { sourceId } of effective.environment.values()) needed.add(sourceId);
  if (only !== 'environment' && effective.awsSourceId !== null) needed.add(effective.awsSourceId);
  const chosen = new Map(bindings.map(({ source }) => [source.id, source]));
  const records = [...needed].flatMap((id) => chosen.get(id) ?? []);

  const key = JSON.stringify([
    turnId,
    bindings.map(({ id }) => id),
    records.map(({ id, version, disabledAt }) => [id, version, disabledAt !== null]),
  ]);
  const plan: SecretsPlan = {
    key,
    purpose,
    use: { sessionId: session.id, userId: session.ownerUserId },
    turnId,
    effective,
    sources: [],
  };
  if (read?.key === key) return plan;
  for (const source of records) {
    const known: SourceReading | undefined = source.disabledAt
      ? { ok: false, error: 'it is disabled' }
      : sources.recent(turnId, source);
    plan.sources.push(
      known ? { source, reading: known } : await openCredential(trx, tenant, secrets, plan, source),
    );
  }
  return plan;
}

async function openCredential(
  trx: Trx,
  tenant: TenantScope,
  secrets: SecretStore,
  { turnId, purpose, use }: SecretsPlan,
  source: SecretSourceRecord,
): Promise<PlannedSource> {
  try {
    const credential = await secrets.resolve(trx, tenant, source.credentialSecretId, {
      purpose: purpose === 'turn' ? 'turn' : 'turn.refresh',
      context: { sessionId: use.sessionId, turnId, secretSourceId: source.id },
    });
    return { source, credential };
  } catch (error) {
    if (!(error instanceof SecretUnavailableError)) throw error;
    return { source, reading: { ok: false, error: 'its stored credential cannot be read' } };
  }
}

/** Asks the sources of a plan, all at once. Call it with no transaction open. */
export async function readSecrets(
  { db, clock, sources: reader }: Pick<SecretsDeps, 'db' | 'clock' | 'sources'>,
  tenant: TenantScope,
  { key, purpose, turnId, use, effective, sources }: SecretsPlan,
): Promise<SecretsRead> {
  const readings = await Promise.all(
    sources.map(async ({ source, credential, reading }) => ({
      source,
      asked: reading === undefined,
      reading: reading ?? (await reader.read(turnId, source, credential ?? '', use)),
    })),
  );
  const asked = readings.filter((entry) => entry.asked);
  if (asked.length > 0) {
    await withTenant(db, tenant, async (trx) => {
      for (const { source, reading } of asked) {
        await appendAudit(trx, tenant, {
          at: clock.now(),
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
  const environment: Record<string, string> = {};
  for (const [variable, { sourceId, field }] of effective.environment) {
    const reading = found.get(sourceId);
    // Left out by `only`.
    if (!reading) continue;
    const value = Object.hasOwn(reading.values, field) ? reading.values[field] : undefined;
    if (value === undefined) {
      const source = sources.find((planned) => planned.source.id === sourceId)?.source;
      return { key, ok: false, error: unusable(source, `it has no field "${field}"`) };
    }
    environment[variable] = value;
  }
  const aws = effective.awsSourceId === null ? null : (found.get(effective.awsSourceId)?.values ?? null);
  return { key, ok: true, environment, aws, expiresAt };
}

const unusable = (source: SecretSourceRecord | undefined, why: string): string =>
  `The secret source "${source?.name ?? ''}" cannot be used: ${why}.`;
