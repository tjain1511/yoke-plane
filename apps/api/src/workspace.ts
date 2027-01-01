import {
  BACKGROUND_SINCE,
  type BackgroundAnswer,
  type BackgroundTask,
  FILE_CHUNK_BYTES,
  type MachineServersAnswer,
  type MachineServersTask,
  type Session,
  type SessionOutputs,
  type WorkspaceAnswer,
  type WorkspaceAnswerOf,
  type WorkspaceProblem,
  type WorkspaceQuery,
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
import { type ByteRange, rangeOf, rangeStart } from './http/ranges.ts';
import {
  type Action,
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
/** Whether the machine answered with this problem. */
export const isProblem = (error: unknown, problem: WorkspaceProblem): boolean =>
  error instanceof ApiError && error.code === 'workspace_failed' && error.details?.['problem'] === problem;

export const settingsOf = (trx: Trx, tenant: TenantScope, config: ApiConfig, session: Session) =>
  loadSettings(trx, tenant, config, { projectId: session.projectId, userId: session.ownerUserId });

type Unavailable = NonNullable<SessionOutputs['files']['reason']>;

function whyUnavailable(settings: ResolvedSettings, machine: Machine | undefined): Unavailable | null {
  if (!settings['workspace.filesEnabled'].value) return 'turned_off';
  return whyNoAnswer(machine, 1);
}

/** `since`: the first version of the questions that has this one. */
function whyNoAnswer(machine: Machine | undefined, since: number): Exclude<Unavailable, 'turned_off'> | null {
  switch (machine?.status) {
    case 'running':
      return (machine.workspace ?? 0) < since ? 'machine_too_old' : null;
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
    default:
      return noAnswer(reason);
  }
}

const noAnswer = (reason: Exclude<Unavailable, 'turned_off'>): ApiError =>
  reason === 'machine_too_old'
    ? failed('too_old', 'the machine of this session is too old for this; a new one can do it')
    : new ApiError('machine_not_running', 'the machine is not running; the next message starts it');

interface AskOptions {
  /** Looks at the settings, before the machine is asked. */
  check?: ((settings: ResolvedSettings) => void) | undefined;
}
/** Everything that a machine can be asked for a person. */
type Question = WorkspaceQuery | BackgroundTask | MachineServersTask;
type AnswerOf<Kind extends Question['kind']> = Extract<
  WorkspaceAnswer | BackgroundAnswer | MachineServersAnswer,
  { kind: Kind }
>;

export interface Asked {
  id: string;
  ctx: Caller;
  sessionId: string;
}
type QueryOf<Kind extends Question['kind']> = Extract<Question, { kind: Kind }>;

/** Leaves a question of the caller for the machine of their session. It is sent when this is committed. */
export async function askInTenant(
  { config }: Pick<WorkspaceDeps, 'config'>,
  call: Action,
  sessionId: string,
  query: WorkspaceQuery,
  { check }: AskOptions = {},
): Promise<Asked> {
  const { trx, ctx, now } = call;
  await stayMember(call);
  const session = await writableSession(call, sessionId, 'workspace.read');
  const settings = await settingsOf(trx, ctx, config, session);
  const machine = await getCurrentMachine(trx, ctx, session.id);
  const reason = whyUnavailable(settings, machine);
  if (reason !== null || !machine) throw refuse(settings, reason ?? 'no_machine');
  check?.(settings);
  // Somebody looks at the machine, so it must not be paused under them.
  await touchSession(trx, ctx, session.id, now);
  return leaveQuestion(call, session, machine, query);
}

/** Asks about what runs in the background. The caller has checked who may do that. */
export const askAboutBackground = (call: Action, session: Session, task: BackgroundTask): Promise<Asked> =>
  askOnMachine(call, session, task, BACKGROUND_SINCE);

/** `since`: the first version of a runtime's answers that has this one. */
export async function askOnMachine(
  call: Action,
  session: Session,
  task: Question,
  since: number,
): Promise<Asked> {
  const machine = await getCurrentMachine(call.trx, call.ctx, session.id);
  const reason = whyNoAnswer(machine, since);
  if (reason !== null || !machine) throw noAnswer(reason ?? 'no_machine');
  return leaveQuestion(call, session, machine, task);
}

async function leaveQuestion(
  { trx, ctx, now }: Action,
  session: Session,
  machine: Machine,
  task: Question,
): Promise<Asked> {
  if ((await countOpenWorkspaceRequests(trx, ctx, { sessionId: session.id, now })) >= MAX_OPEN) {
    throw failed('busy', 'the machine still works on earlier questions; try again in a moment');
  }
  const id = await createWorkspaceRequest(trx, ctx, {
    ...{ sessionId: session.id, machineId: machine.id, task, now },
    expiresAt: new Date(now.getTime() + ANSWER_SECONDS * 1_000 + MARGIN_MS),
  });
  return { id, ctx, sessionId: session.id };
}

/** The answer to it. No transaction may be open while it waits. */
export async function waitForAnswer<Kind extends Question['kind']>(
  { db, clock, answers }: WorkspaceDeps,
  { id, ctx, sessionId }: Asked,
  query: QueryOf<Kind>,
  signal: AbortSignal,
): Promise<AnswerOf<Kind>> {
  const outcome = await answers.wait(db, ctx, id, { limitMs: ANSWER_SECONDS * 1_000 + MARGIN_MS, signal });
  if (!outcome) throw failed('timed_out', 'the machine did not answer in time');
  if (!outcome.ok) throw failed(outcome.problem, outcome.error);
  const { answer } = outcome;
  if (answer.kind !== query.kind) throw new Error(`the machine answered ${answer.kind} to ${query.kind}`);
  if (answer.kind === 'overview') {
    const { directory, repositories } = answer;
    await withTenant(db, ctx, (trx) =>
      setWorkspaceOverview(trx, ctx, sessionId, {
        overview: { directory, repositories },
        now: clock.now(),
      }),
    );
  }
  return answer as AnswerOf<Kind>;
}

/**
 * Asks the machine of the caller's session and waits for the answer. The question is a row, because
 * another process may hold the connection of the machine. No transaction is open while it waits.
 */
export async function askWorkspace<Kind extends WorkspaceQuery['kind']>(
  deps: WorkspaceDeps,
  request: FastifyRequest,
  reply: FastifyReply,
  query: QueryOf<Kind>,
  options: AskOptions = {},
): Promise<{ answer: WorkspaceAnswerOf<Kind>; ctx: Caller }> {
  return askMachine(deps, request, reply, query, (call) =>
    askInTenant(deps, call, sessionIdOf(request), query, options),
  );
}

/** `ask` leaves the question, in a transaction that ends before the wait for the answer begins. */
export async function askMachine<Kind extends Question['kind']>(
  deps: WorkspaceDeps,
  request: FastifyRequest,
  reply: FastifyReply,
  query: QueryOf<Kind>,
  ask: (call: TenantCall) => Promise<Asked>,
): Promise<{ answer: AnswerOf<Kind>; ctx: Caller }> {
  const asked = await runInTenant(deps, request, reply, ask);
  const gone = new AbortController();
  const stop = () => {
    gone.abort();
  };
  reply.raw.once('close', stop);
  try {
    return { answer: await waitForAnswer(deps, asked, query, gone.signal), ctx: asked.ctx };
  } finally {
    reply.raw.off('close', stop);
  }
}

export const tooLarge = (limit: number) =>
  new ApiError('workspace_failed', `the file has more than ${String(limit)} bytes`, {
    details: { problem: 'too_large', limit },
  });

/**
 * A file of the machine, or the part of it that a `Range` header asks for: one piece after the other, so
 * that neither process ever holds all of it. The first one is here already.
 */
export async function readMachineFile(
  ask: (query: QueryOf<'file'>) => Promise<WorkspaceAnswerOf<'file'>>,
  {
    path,
    commit,
    range: header,
    limit,
  }: {
    path: string;
    commit: string | null;
    range: string | undefined;
    /** Known after the first. */ limit: () => number;
  },
): Promise<{
  file: WorkspaceAnswerOf<'file'>;
  range: ByteRange | 'unsatisfiable' | null;
  content: AsyncIterable<Uint8Array>;
}> {
  const part = async (offset: number) => {
    const answer = await ask({ kind: 'file', path, offset, length: FILE_CHUNK_BYTES, commit });
    return { file: answer, data: Buffer.from(answer.data, 'base64') };
  };
  let { file, data } = await part(rangeStart(header));
  if (file.bytes > limit()) throw tooLarge(limit());
  const range = rangeOf(header, file.bytes);
  const [from, to] =
    range === null ? [0, file.bytes] : range === 'unsatisfiable' ? [0, 0] : [range.start, range.end + 1];
  if (file.offset !== from && to > from) ({ file, data } = await part(from));
  async function* content() {
    for (let sent = from; sent < to;) {
      // It got shorter meanwhile. The browser sees that something is missing.
      if (data.length === 0) throw new Error('the file changed while it was sent');
      const rest = data.subarray(0, to - sent);
      sent += rest.length;
      yield rest;
      if (sent < to) ({ data } = await part(sent));
    }
  }
  return { file, range, content: content() };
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
    previews: {
      hasAddress: config.YOKE_PORTS_URL !== undefined,
      network: settings['workspace.previewNetwork'].value,
    },
  };
}
