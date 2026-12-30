import type {
  Session,
  SessionOutputs,
  WorkspaceAnswerOf,
  WorkspaceProblem,
  WorkspaceQuery,
} from '@yoke/contracts';
import {
  artifactUsage,
  countOpenWorkspaceRequests,
  createWorkspaceRequest,
  getCurrentMachine,
  getWorkspaceOverview,
  listArtifacts,
  listSentImages,
  type Machine,
  setWorkspaceOverview,
  touchSession,
  type TenantScope,
  type Trx,
  withTenant,
  type WorkspaceAnswers,
} from '@yoke/db';
import { allows, canAccessSession, type ResolvedSettings } from '@yoke/domain';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ApiConfig } from './config.ts';
import type { ApiDependencies } from './dependencies.ts';
import { ApiError } from './http/errors.ts';
import {
  type Caller,
  runInTenant,
  sessionIdOf,
  stayMember,
  type TenantCall,
  writableSession,
} from './http/tenant.ts';
import { loadSettings, refusedBy } from './settings.ts';

export type WorkspaceDeps = Pick<ApiDependencies, 'db' | 'clock' | 'config'> & { answers: WorkspaceAnswers };

/** How long the machine has for one answer. Old versions of files are fetched from the host first. */
const ANSWER_SECONDS = 20;
/** For the way there and back. */
const MARGIN_MS = 3_000;
/** Of one session, before more are refused. */
const MAX_OPEN = 24;

const failed = (problem: WorkspaceProblem, message: string) =>
  new ApiError('workspace_failed', message, { details: { problem } });

export const settingsOf = (trx: Trx, tenant: TenantScope, config: ApiConfig, session: Session) =>
  loadSettings(trx, tenant, config, { projectId: session.projectId, userId: session.ownerUserId });

type Unavailable = NonNullable<SessionOutputs['files']['reason']>;

function whyUnavailable(settings: ResolvedSettings, machine: Machine | undefined): Unavailable | null {
  if (!settings['workspace.filesEnabled'].value) return 'turned_off';
  switch (machine?.status) {
    case 'running':
      return machine.workspace === null ? 'machine_too_old' : null;
    case 'pausing':
    case 'paused':
      return 'machine_paused';
    case 'requested':
    case 'provisioning':
    case 'resuming':
    case 'booting':
      return 'machine_starting';
    default:
      return 'no_machine';
  }
}

function refuse(settings: ResolvedSettings, reason: Unavailable): ApiError {
  switch (reason) {
    case 'turned_off': {
      const key = 'workspace.filesEnabled';
      return refusedBy('not_allowed_by_policy', 'looking at files is turned off', key, settings[key]);
    }
    case 'machine_too_old':
      return failed('too_old', 'the machine of this session is too old for this; a new one can do it');
    default:
      return new ApiError('machine_not_running', 'the machine is not running; the next message starts it');
  }
}

interface AskOptions {
  /** Looks at the settings, before the machine is asked. */
  check?: (settings: ResolvedSettings) => void;
}

/**
 * Asks the machine of the caller's session and waits for the answer. The question is a row, because
 * another process may hold the connection of the machine. No transaction is open while it waits.
 */
export async function askWorkspace<Kind extends WorkspaceQuery['kind']>(
  deps: WorkspaceDeps,
  request: FastifyRequest,
  reply: FastifyReply,
  query: Extract<WorkspaceQuery, { kind: Kind }>,
  { check }: AskOptions = {},
): Promise<{ answer: WorkspaceAnswerOf<Kind>; ctx: Caller }> {
  const { db, clock, config, answers } = deps;
  const asked = await runInTenant(deps, request, reply, async (call) => {
    const { trx, ctx, now } = call;
    await stayMember(call);
    const session = await writableSession(call, sessionIdOf(request), 'workspace.read');
    const settings = await settingsOf(trx, ctx, config, session);
    const machine = await getCurrentMachine(trx, ctx, session.id);
    const reason = whyUnavailable(settings, machine);
    if (reason !== null || !machine) throw refuse(settings, reason ?? 'no_machine');
    check?.(settings);
    if ((await countOpenWorkspaceRequests(trx, ctx, { sessionId: session.id, now })) >= MAX_OPEN) {
      throw failed('busy', 'the machine still works on earlier questions; try again in a moment');
    }
    // Somebody looks at the machine, so it must not be paused under them.
    await touchSession(trx, ctx, session.id, now);
    const id = await createWorkspaceRequest(trx, ctx, {
      ...{ sessionId: session.id, machineId: machine.id, task: query, now },
      expiresAt: new Date(now.getTime() + ANSWER_SECONDS * 1_000 + MARGIN_MS),
    });
    return { id, ctx, sessionId: session.id };
  });
  const gone = new AbortController();
  const stop = () => {
    gone.abort();
  };
  reply.raw.once('close', stop);
  const outcome = await answers
    .wait(db, asked.ctx, asked.id, { limitMs: ANSWER_SECONDS * 1_000 + MARGIN_MS, signal: gone.signal })
    .finally(() => reply.raw.off('close', stop));
  if (!outcome) throw failed('timed_out', 'the machine did not answer in time');
  if (!outcome.ok) throw failed(outcome.problem, outcome.error);
  const { answer } = outcome;
  if (answer.kind !== query.kind) throw new Error(`the machine answered ${answer.kind} to ${query.kind}`);
  if (answer.kind === 'overview') {
    const { directory, repositories } = answer;
    await withTenant(db, asked.ctx, (trx) =>
      setWorkspaceOverview(trx, asked.ctx, asked.sessionId, {
        overview: { directory, repositories },
        now: clock.now(),
      }),
    );
  }
  return { answer: answer as WorkspaceAnswerOf<Kind>, ctx: asked.ctx };
}

/** How long the runtime is told to work at most. */
export const secondsToAnswer = (expiresAt: Date, now: Date): number =>
  Math.max(1, Math.floor((expiresAt.getTime() - now.getTime() - MARGIN_MS) / 1_000));

/** What a session produced. For a session from `readableSession`. */
export async function sessionOutputs(
  { trx, ctx }: Pick<TenantCall, 'trx' | 'ctx'>,
  config: ApiConfig,
  session: Session,
): Promise<SessionOutputs> {
  const settings = await settingsOf(trx, ctx, config, session);
  const known = await getWorkspaceOverview(trx, ctx, session.id);
  const usage = await artifactUsage(trx, ctx, session.id);
  const mayLook = allows(ctx, 'workspace.read') && canAccessSession(ctx, session, 'workspace.read');
  const reason = mayLook
    ? whyUnavailable(settings, await getCurrentMachine(trx, ctx, session.id))
    : 'not_owner';
  return {
    overview: known?.overview ?? null,
    overviewAt: known?.at.toISOString() ?? null,
    artifacts: await listArtifacts(trx, ctx, session.id),
    images: await listSentImages(trx, ctx, session.id),
    usedBytes: usage.bytes,
    limits: {
      enabled: settings['workspace.artifactsEnabled'].value,
      artifactBytes: settings['workspace.maxArtifactBytes'].value,
      sessionBytes: settings['workspace.maxArtifactBytesPerSession'].value,
    },
    files: {
      available: reason === null,
      reason,
      viewBytes: settings['workspace.maxViewBytes'].value,
      downloadBytes: settings['workspace.maxDownloadBytes'].value,
    },
  };
}
