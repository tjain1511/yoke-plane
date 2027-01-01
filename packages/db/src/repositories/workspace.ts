import {
  type Artifact,
  type FileKind,
  type SentImage,
  type WorkspaceOutcome,
  type WorkspaceOverview,
  type WorkspaceTask,
  RUNTIME_CONTROL_CHANNEL,
} from '@yoke/contracts';
import { type Selectable, sql } from 'kysely';
import type { Db } from '../client.ts';
import type { Database } from '../schema.ts';
import { type TenantScope, type Trx, withTenant } from '../tenancy.ts';
import { newId, storableText, toJson } from '../values.ts';
import type { RuntimeBinding } from './runtime-tokens.ts';

/** Says that a machine answered a question about its files. The payload is the ID of the request. */
export const WORKSPACE_ANSWERS_CHANNEL = 'workspace_answers';

// ---------------------------------------------------------------- Questions to a machine

export interface WorkspaceAsk {
  id: string;
  task: WorkspaceTask;
  expiresAt: Date;
}

/** How many questions of a session have no answer yet. */
export async function countOpenWorkspaceRequests(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, now }: { sessionId: string; now: Date },
): Promise<number> {
  const { count } = await trx
    .selectFrom('workspace_requests')
    .select(({ fn }) => fn.countAll<number>().as('count'))
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('expires_at', '>', now)
    .where('outcome', 'is', null)
    .executeTakeFirstOrThrow();
  return count;
}

/** Leaves a question for a machine. The api instance that holds its runtime sends it on commit. */
export async function createWorkspaceRequest(
  trx: Trx,
  tenant: TenantScope,
  input: { sessionId: string; machineId: string; task: WorkspaceTask; expiresAt: Date; now: Date },
): Promise<string> {
  const { organizationId } = tenant;
  const { sessionId, machineId, task, expiresAt, now } = input;
  // Answers that nobody came for.
  await trx
    .deleteFrom('workspace_requests')
    .where('organization_id', '=', organizationId)
    .where('session_id', '=', sessionId)
    .where('expires_at', '<', now)
    .execute();
  const id = newId();
  await trx
    .insertInto('workspace_requests')
    .values({
      ...{ id, organization_id: organizationId, session_id: sessionId, session_vm_id: machineId },
      ...{ task: toJson(task), created_at: now, expires_at: expiresAt, sent_at: null, outcome: null },
    })
    .execute();
  const payload = `${organizationId}:${machineId}:workspace`;
  await sql`select pg_notify(${RUNTIME_CONTROL_CHANNEL}, ${payload})`.execute(trx);
  return id;
}

/** These change something. All others only look. */
const DEEDS: readonly WorkspaceTask['kind'][] = ['keep', 'remove_server', 'end_process'];

/**
 * What this machine was not asked yet, oldest first. Each is returned once. With `repeat`, for a new connection
 * of the runtime, also what the one before may have lost, unless it could be done twice.
 */
export async function takeWorkspaceRequests(
  trx: Trx,
  { organizationId, machineId }: RuntimeBinding,
  { now, repeat = false }: { now: Date; repeat?: boolean },
): Promise<WorkspaceAsk[]> {
  const open = trx
    .selectFrom('workspace_requests')
    .select('id')
    .where('organization_id', '=', organizationId)
    .where('session_vm_id', '=', machineId)
    .where('outcome', 'is', null)
    .where('expires_at', '>', now)
    .forUpdate();
  // What the last connection takes at this moment is waited for, and then repeated.
  const due = await (
    repeat
      ? open.where((eb) =>
          eb.or([eb('sent_at', 'is', null), eb(sql<string>`task ->> 'kind'`, 'not in', DEEDS)]),
        )
      : open.where('sent_at', 'is', null).skipLocked()
  ).execute();
  if (due.length === 0) return [];
  const ids = due.map(({ id }) => id);
  const rows = await trx
    .updateTable('workspace_requests')
    .set({ sent_at: now })
    .where('organization_id', '=', organizationId)
    .where('id', 'in', ids)
    .returning(['id', 'task', 'expires_at'])
    .execute();
  return rows
    .map(({ id, task, expires_at }) => ({ id, task, expiresAt: expires_at }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** False when this machine was not asked, or whoever asked has given up. */
export async function answerWorkspaceRequest(
  trx: Trx,
  { organizationId, machineId }: RuntimeBinding,
  { id, outcome }: { id: string; outcome: WorkspaceOutcome },
): Promise<boolean> {
  const { numUpdatedRows } = await trx
    .updateTable('workspace_requests')
    .set({ outcome: toJson(outcome) })
    .where('organization_id', '=', organizationId)
    .where('session_vm_id', '=', machineId)
    .where('id', '=', id)
    .where('sent_at', 'is not', null)
    .where('outcome', 'is', null)
    .executeTakeFirst();
  if (numUpdatedRows === 0n) return false;
  await sql`select pg_notify(${WORKSPACE_ANSWERS_CHANNEL}, ${id})`.execute(trx);
  return true;
}

/** Whoever waits in this process for answers of machines. One for each process that listens. */
export class WorkspaceAnswers {
  readonly #waiting = new Map<string, () => void>();

  /** Takes the payload of a notification on `WORKSPACE_ANSWERS_CHANNEL`. */
  notified(id: string): void {
    this.#waiting.get(id)?.();
  }

  /** The answer, once, or undefined when none came in time. No transaction is open meanwhile. */
  async wait(
    db: Db,
    tenant: TenantScope,
    id: string,
    { limitMs, pollMs = 1_000, signal }: { limitMs: number; pollMs?: number; signal?: AbortSignal },
  ): Promise<WorkspaceOutcome | undefined> {
    const until = performance.now() + limitMs;
    try {
      for (;;) {
        // Before looking, so that an answer in between is not missed.
        let timer: NodeJS.Timeout | undefined;
        const left = until - performance.now();
        const woken = new Promise<void>((resolve) => {
          this.#waiting.set(id, resolve);
          signal?.addEventListener('abort', () => {
            resolve();
          });
          timer = setTimeout(resolve, Math.max(0, Math.min(pollMs, left)));
        });
        const outcome = await withTenant(db, tenant, (trx) => takeAnswer(trx, tenant, id));
        if (outcome || left <= 0 || signal?.aborted) {
          clearTimeout(timer);
          return outcome;
        }
        await woken;
        clearTimeout(timer);
      }
    } finally {
      this.#waiting.delete(id);
    }
  }
}

async function takeAnswer(trx: Trx, tenant: TenantScope, id: string): Promise<WorkspaceOutcome | undefined> {
  const row = await trx
    .deleteFrom('workspace_requests')
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .where('outcome', 'is not', null)
    .returning('outcome')
    .executeTakeFirst();
  return row?.outcome ? (JSON.parse(row.outcome) as WorkspaceOutcome) : undefined;
}

// ---------------------------------------------------------------- The last report

export async function setWorkspaceOverview(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
  { overview, now }: { overview: WorkspaceOverview; now: Date },
): Promise<void> {
  const values = { overview: toJson(overview), reported_at: now };
  await trx
    .insertInto('workspace_overviews')
    .values({ session_id: sessionId, organization_id: tenant.organizationId, ...values })
    .onConflict((conflict) => conflict.column('session_id').doUpdateSet(values))
    .execute();
}

export async function getWorkspaceOverview(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<{ overview: WorkspaceOverview; at: Date } | undefined> {
  const row = await trx
    .selectFrom('workspace_overviews')
    .select(['overview', 'reported_at'])
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .executeTakeFirst();
  return row && { overview: row.overview, at: row.reported_at };
}

// ---------------------------------------------------------------- Artifacts

/** Where the bytes of artifacts are, as `AttachmentStore` is for images. */
export interface ArtifactStore {
  /** Also in the place of what was there. */
  put(trx: Trx, tenant: TenantScope, id: string, content: Uint8Array): Promise<void>;
  read(
    trx: Trx,
    tenant: TenantScope,
    id: string,
    range?: { offset: number; length: number },
  ): Promise<Uint8Array | undefined>;
  remove(trx: Trx, tenant: TenantScope, id: string): Promise<void>;
}

export const databaseArtifactStore: ArtifactStore = {
  async put(trx, tenant, id, bytes) {
    const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    await trx
      .insertInto('artifact_contents')
      .values({ artifact_id: id, organization_id: tenant.organizationId, content })
      .onConflict((conflict) => conflict.column('artifact_id').doUpdateSet({ content }))
      .execute();
  },
  async read(trx, tenant, id, range) {
    const part =
      range && sql<Buffer>`substring(content from ${range.offset + 1}::integer for ${range.length}::integer)`;
    const row = await trx
      .selectFrom('artifact_contents')
      .select(part ? part.as('content') : 'content')
      .where('organization_id', '=', tenant.organizationId)
      .where('artifact_id', '=', id)
      .executeTakeFirst();
    return row?.content;
  },
  async remove(trx, tenant, id) {
    await trx
      .deleteFrom('artifact_contents')
      .where('organization_id', '=', tenant.organizationId)
      .where('artifact_id', '=', id)
      .execute();
  },
};

const toArtifact = (row: Selectable<Database['artifacts']>): Artifact => ({
  id: row.id,
  title: row.title,
  path: row.path,
  fileKind: row.file_kind,
  mediaType: row.media_type,
  bytes: row.bytes,
  sha256: row.sha256,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
});

const MAX_LISTED_ARTIFACTS = 500;

/** The newest first. */
export async function listArtifacts(trx: Trx, tenant: TenantScope, sessionId: string): Promise<Artifact[]> {
  const rows = await trx
    .selectFrom('artifacts')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('deleted_at', 'is', null)
    .orderBy('updated_at', 'desc')
    .orderBy('id', 'desc')
    .limit(MAX_LISTED_ARTIFACTS)
    .execute();
  return rows.map(toArtifact);
}

export async function getArtifact(
  trx: Trx,
  tenant: TenantScope,
  { id, sessionId }: { id: string; sessionId: string },
): Promise<Artifact | undefined> {
  const row = await trx
    .selectFrom('artifacts')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  return row && toArtifact(row);
}

/** What was kept from this place before, also when somebody deleted it since. */
export async function findArtifactAt(
  trx: Trx,
  tenant: TenantScope,
  { sessionId, path }: { sessionId: string; path: string },
): Promise<{ artifact: Artifact; deleted: boolean } | undefined> {
  const row = await trx
    .selectFrom('artifacts')
    .selectAll()
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where(sql<boolean>`md5(path) = md5(${storableText(path)})`)
    .executeTakeFirst();
  return row && { artifact: toArtifact(row), deleted: row.deleted_at !== null };
}

/** The space that the artifacts of a session take, and how many there are. */
export async function artifactUsage(
  trx: Trx,
  tenant: TenantScope,
  sessionId: string,
): Promise<{ bytes: number; count: number }> {
  return trx
    .selectFrom('artifacts')
    .select(({ fn }) => [
      sql<number>`coalesce(sum(bytes), 0)::float8`.as('bytes'),
      fn.countAll<number>().as('count'),
    ])
    .where('organization_id', '=', tenant.organizationId)
    .where('session_id', '=', sessionId)
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow();
}

export interface NewArtifact {
  sessionId: string;
  path: string;
  title: string;
  fileKind: FileKind;
  mediaType: string;
  sha256: string;
  content: Uint8Array;
  now: Date;
}

/** Keeps a file, in the place of an earlier one from the same path. Lock the session first. */
export async function saveArtifact(
  trx: Trx,
  tenant: TenantScope,
  store: ArtifactStore,
  { sessionId, path, title, fileKind, mediaType, sha256, content, now }: NewArtifact,
): Promise<Artifact> {
  const values = {
    title: storableText(title),
    file_kind: fileKind,
    media_type: mediaType,
    bytes: content.length,
    sha256,
    updated_at: now,
    deleted_at: null,
  };
  const before = await findArtifactAt(trx, tenant, { sessionId, path });
  const row = before
    ? await trx
        .updateTable('artifacts')
        .set(values)
        .where('organization_id', '=', tenant.organizationId)
        .where('id', '=', before.artifact.id)
        .returningAll()
        .executeTakeFirstOrThrow()
    : await trx
        .insertInto('artifacts')
        .values({
          ...{ id: newId(), organization_id: tenant.organizationId, session_id: sessionId },
          ...{ path: storableText(path), created_at: now },
          ...values,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
  await store.put(trx, tenant, row.id, content);
  return toArtifact(row);
}

/** The same file under another name. */
export async function renameArtifact(
  trx: Trx,
  tenant: TenantScope,
  { id, title, now }: { id: string; title: string; now: Date },
): Promise<Artifact> {
  const row = await trx
    .updateTable('artifacts')
    .set({ title: storableText(title), updated_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow();
  return toArtifact(row);
}

export async function deleteArtifact(
  trx: Trx,
  tenant: TenantScope,
  store: ArtifactStore,
  { id, now }: { id: string; now: Date },
): Promise<void> {
  await trx
    .updateTable('artifacts')
    .set({ deleted_at: now })
    .where('organization_id', '=', tenant.organizationId)
    .where('id', '=', id)
    .execute();
  await store.remove(trx, tenant, id);
}

const MAX_LISTED_IMAGES = 200;

/** The images that were sent in a session, the newest first. */
export async function listSentImages(trx: Trx, tenant: TenantScope, sessionId: string): Promise<SentImage[]> {
  const rows = await trx
    .selectFrom('attachments')
    .innerJoin('messages', 'messages.id', 'attachments.message_id')
    .select([
      ...(['attachments.id', 'attachments.name', 'attachments.media_type', 'attachments.bytes'] as const),
      ...(['attachments.width', 'attachments.height', 'messages.id as message_id'] as const),
      'messages.created_at as sent_at',
    ])
    .where('attachments.organization_id', '=', tenant.organizationId)
    .where('attachments.session_id', '=', sessionId)
    .orderBy('messages.created_at', 'desc')
    .orderBy('attachments.position')
    .limit(MAX_LISTED_IMAGES)
    .execute();
  return rows.map((row) => ({
    ...{ id: row.id, name: row.name, mediaType: row.media_type, bytes: row.bytes },
    ...{ width: row.width, height: row.height },
    ...{ messageId: row.message_id, sentAt: row.sent_at.toISOString() },
  }));
}
