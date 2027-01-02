import { randomUUID } from 'node:crypto';
import {
  type ArtifactReply,
  type ControlFrame,
  type ConnectorCredentialResult,
  type CredentialsResult,
  type GitCredentialsResult,
  type ImageResult,
  type PullRequestResult,
  type SkillResult,
  RUNTIME_PROTOCOL_VERSION,
  RuntimeFrame,
  DESKTOP_WINDOW_BYTES,
  TERMINAL_WINDOW_BYTES,
} from '@yoke/contracts';
import {
  announceRuntimeConnection,
  answerWorkspaceRequest,
  appendAudit,
  consumeRuntimeToken,
  describeRuntimeToken,
  endAccessGrant,
  getAccessGrant,
  getSession,
  lockSession,
  mintRuntimeToken,
  type RuntimeBinding,
  setTenant,
  setWorkspaceOverview,
  takeAccessRequests,
  takeWorkspaceRequests,
  updateMachine,
  withTenant,
} from '@yoke/db';
import { isLiveMachine } from '@yoke/domain';
import type { FastifyBaseLogger } from 'fastify';
import { type RawData, WebSocket } from 'ws';
import { z } from 'zod';
import type { ApiDependencies } from '../dependencies.ts';
import type { GitAccounts } from '../git-accounts.ts';
import { dueRequests, finishOperation, noteProgress, refreshPullRequest } from '../session-repository.ts';
import type { SecretLeases } from '../secret-leases.ts';
import type { SourceReader } from '../source-reader.ts';
import { loadSettings } from '../settings.ts';
import { secondsToAnswer } from '../workspace.ts';
import { ArtifactReceiver } from './artifacts.ts';
import { answerConnectorRequest } from './connector-access.ts';
import { answerCredentialsRequest } from './credentials.ts';
import { type DispatchCause, sendDue } from './dispatch.ts';
import { MachineEnvironment } from './environment.ts';
import { answerGitCredentialsRequest } from './git-credentials.ts';
import { answerImageRequest } from './images.ts';
import { ingestHeartbeat, ingestTurnEvent } from './ingest.ts';
import { ingestMachineReport } from './machine-report.ts';
import { markRuntimeConnected } from './machine-status.ts';
import { answerPullRequestRequest } from './pull-requests.ts';
import { answerPluginRequest, answerSkillRequest } from './skills.ts';

type Hello = Extract<RuntimeFrame, { type: 'hello' }>;
type CredentialsRequest = Extract<RuntimeFrame, { type: 'credentials.request' }>;
type ConnectorRequest = Extract<RuntimeFrame, { type: 'connector.request' }>;
type GitCredentialsRequest = Extract<RuntimeFrame, { type: 'git.credentials.request' }>;
type RepositoryResult = Extract<RuntimeFrame, { type: 'repository.result' }>;
type PullRequestRequest = Extract<RuntimeFrame, { type: 'pull_request.request' }>;
type ImageRequest = Extract<RuntimeFrame, { type: 'image.request' }>;
type ArtifactFrame = Extract<RuntimeFrame, { type: 'artifact.offer' | 'artifact.part' }>;
type SkillRequest = Extract<RuntimeFrame, { type: 'skill.request' | 'plugin.request' }>;
type RejectReason = Extract<ControlFrame, { type: 'rejected' }>['reason'];

/** WebSocket close codes. The runtime reconnects after any of them unless it was `rejected`. */
const CLOSE = { goingAway: 1001, policy: 1008, internal: 1011, replaced: 4000 } as const;

const RESUME_TOKEN_MAX_MS = 24 * 60 * 60 * 1000;
/** Frames waiting to be stored before the socket is no longer read. */
const MAX_WAITING_FRAMES = 200;

/** Requests for credentials that wait for an answer, before more are refused. */
const MAX_WAITING_REQUESTS = 4;

export interface RuntimeDeps extends Pick<
  ApiDependencies,
  'db' | 'clock' | 'config' | 'secrets' | 'attachments' | 'artifacts' | 'skills' | 'plugins' | 'timings'
> {
  sources: SourceReader;
  leases: SecretLeases;
  git: GitAccounts;
}

export interface ConnectionHooks {
  /** The handshake succeeded. */
  onBound: (connection: RuntimeConnection) => void;
  onClosed: (connection: RuntimeConnection) => void;
}

/** The control plane's end of one runtime's WebSocket. */
export class RuntimeConnection {
  readonly #deps: RuntimeDeps;
  readonly #socket: WebSocket;
  readonly #hooks: ConnectionHooks;
  readonly #waiting: RawData[] = [];
  readonly #handshakeTimer: NodeJS.Timeout;
  readonly #probeTimer: NodeJS.Timeout;
  /** Resolves when the socket is closed and its end was recorded. */
  readonly closed: Promise<void>;
  #log: FastifyBaseLogger;
  #binding: RuntimeBinding | undefined;
  #order = 0n;
  #storing = false;
  #answersProbe = true;
  #dispatching = false;
  /** Why to look for work next, when there is a reason. */
  #cause: DispatchCause | undefined;
  #shutdownSent = false;
  #requests = 0;
  /** Ends with the last request for credentials. */
  #answering: Promise<void> = Promise.resolve();
  #gitRequests = 0;
  #answeringGit: Promise<void> = Promise.resolve();
  #pullRequestAsked = false;
  #imageRequests = 0;
  /** Said in the hello. A runtime that cannot fetch images gets no turn that has any. */
  #takesImages = false;
  #hasActivities = false;
  #takesMessages = false;
  /** It answers questions about its files, and hands over artifacts. */
  #hasWorkspace = false;
  #artifacts: ArtifactReceiver | undefined;
  #receiving: Promise<void> = Promise.resolve();
  #skillRequests = 0;
  /** Said in the hello. A runtime from before there were skills gets its turns without them. */
  #takesSkills = false;
  #takesPlugins = false;
  #takesConnectors = false;
  #connectorRequests = 0;
  #clonesBetweenTurns = false;
  /** Missing for a runtime that gives values to its turns only. */
  #environment: MachineEnvironment | undefined;
  #closeReason: string | undefined;

  constructor(socket: WebSocket, deps: RuntimeDeps, log: FastifyBaseLogger, hooks: ConnectionHooks) {
    this.#socket = socket;
    this.#deps = deps;
    this.#hooks = hooks;
    this.#log = log.child({ runtimeConnection: randomUUID() });
    this.#handshakeTimer = setTimeout(() => {
      this.#close(CLOSE.policy, 'no hello in time');
    }, deps.timings.handshakeMs);
    this.#probeTimer = setInterval(() => {
      if (!this.#answersProbe) {
        this.#closeReason ??= 'connection lost';
        socket.terminate();
        return;
      }
      this.#answersProbe = false;
      socket.ping();
    }, deps.timings.runtimeProbeMs);

    socket.on('pong', () => {
      this.#answersProbe = true;
    });
    socket.on('message', (data) => {
      this.#waiting.push(data);
      if (this.#waiting.length >= MAX_WAITING_FRAMES) socket.pause();
      if (!this.#storing) void this.#work();
    });
    // `close` always follows.
    socket.on('error', (error) => {
      this.#log.warn({ err: error }, 'runtime connection error');
    });
    this.closed = new Promise((resolve) => {
      socket.on('close', (code) => {
        void this.#onClosed(code).finally(resolve);
      });
    });
  }

  get binding(): RuntimeBinding | undefined {
    return this.#binding;
  }
  /** Grows with every connection of a machine; the highest is the one that counts. */
  get order(): bigint {
    return this.#order;
  }

  /** Something may be due for this machine. */
  dispatch(cause: Partial<DispatchCause> = {}): void {
    if (!this.#binding) return;
    this.#cause = {
      reconnected: (cause.reconnected ?? false) || (this.#cause?.reconnected ?? false),
      awake: (cause.awake ?? false) || (this.#cause?.awake ?? false),
    };
    if (!this.#dispatching) void this.#runDispatch(this.#binding);
  }

  /** Tells the runtime to dial for the access that somebody waits for. A slow turn does not hold it up. */
  openAccess({ repeat = false } = {}): void {
    const binding = this.#binding;
    // One that was replaced would lose them.
    if (!binding || !this.#isOpen) return;
    this.#sendAccessRequests(binding, repeat).catch((error: unknown) => {
      this.#log.error({ err: error }, 'could not ask the runtime to open access');
    });
  }

  async #sendAccessRequests(binding: RuntimeBinding, repeat: boolean): Promise<void> {
    const { db, clock } = this.#deps;
    const now = clock.now();
    const due = await withTenant(db, binding, (trx) => takeAccessRequests(trx, binding, { now, repeat }));
    for (const { grant, dialUrl, token } of due) {
      const { id: grantId, kind, port } = grant;
      const maxSeconds = Math.ceil((grant.expiresAt.getTime() - now.getTime()) / 1000);
      await this.#send({
        type: 'access.open',
        grantId,
        kind,
        port,
        url: dialUrl,
        token,
        maxSeconds,
        ...(kind === 'terminal' && { window: TERMINAL_WINDOW_BYTES }),
        ...(kind === 'desktop' && {
          window: DESKTOP_WINDOW_BYTES,
          desktop: { viewOnly: grant.viewOnly, clipboard: grant.clipboard },
        }),
      });
    }
  }

  /** What the whole machine has of its session may have changed. */
  syncEnvironment(): void {
    if (this.#isOpen) this.#environment?.sync();
  }

  /** Tells the runtime what somebody asked of its repository. */
  workOnRepository(): void {
    const binding = this.#binding;
    if (!binding) return;
    this.#sendRepositoryRequests(binding).catch((error: unknown) => {
      this.#log.error({ err: error }, 'could not send what was asked of the repository');
    });
  }

  async #sendRepositoryRequests(binding: RuntimeBinding): Promise<void> {
    const due = await dueRequests(this.#deps, binding, { clones: this.#clonesBetweenTurns });
    for (const request of due) await this.#send(request);
  }

  /**
   * Tells the runtime what somebody wants to know about its files. `repeat`: also what was sent over the
   * connection before this one and has no answer. After a pause that one leads nowhere.
   */
  askWorkspace({ repeat = false } = {}): void {
    const binding = this.#binding;
    if (!binding || !this.#hasWorkspace || !this.#isOpen) return;
    this.#sendWorkspaceRequests(binding, repeat).catch((error: unknown) => {
      this.#log.error({ err: error }, 'could not ask the runtime about its files');
    });
  }

  async #sendWorkspaceRequests(binding: RuntimeBinding, repeat: boolean): Promise<void> {
    const { db, clock } = this.#deps;
    const now = clock.now();
    const due = await withTenant(db, binding, (trx) => takeWorkspaceRequests(trx, binding, { now, repeat }));
    for (const { id: requestId, task, expiresAt } of due) {
      const maxSeconds = secondsToAnswer(expiresAt, now);
      await this.#send({ type: 'workspace.request', requestId, task, maxSeconds });
    }
  }

  /** In a line of its own: events do not wait while a file is stored. */
  #receive(receiver: ArtifactReceiver, frame: ArtifactFrame): void {
    const { requestId } = frame;
    this.#receiving = this.#receiving.then(async () => {
      if (!this.#isOpen) return;
      const reply = await (
        frame.type === 'artifact.offer' ? receiver.offer(frame) : receiver.part(frame)
      ).catch((error: unknown): ArtifactReply => {
        this.#log.error({ err: error }, 'could not keep an artifact');
        return { ok: false, problem: 'failed', error: 'the control plane could not store the file' };
      });
      await this.#send({ type: 'artifact.reply', requestId, reply });
    });
  }

  async #repositoryAnswered(binding: RuntimeBinding, result: RepositoryResult): Promise<void> {
    const finished = await finishOperation(this.#deps, binding, result);
    if (!finished) {
      this.#log.warn({ operationId: result.requestId }, 'the runtime answered something that nobody asked');
      return;
    }
    // Its checks start over. Not awaited: events must not wait for the host.
    if (finished.operation.action.kind !== 'push' || !result.outcome.ok || !finished.pullRequest) return;
    const place = { sessionId: binding.sessionId, repositoryId: finished.operation.repositoryId };
    refreshPullRequest(this.#deps, binding, place, { force: true }).catch((error: unknown) => {
      this.#log.warn({ err: error }, 'could not look at the pull request after a push');
    });
  }

  /** The runtime could not dial. Whoever holds the browser's side finds out from the database. */
  async #accessFailed(binding: RuntimeBinding, grantId: string): Promise<void> {
    const { db, clock } = this.#deps;
    this.#log.warn({ grantId }, 'the runtime could not open its side of an access grant');
    await withTenant(db, binding, async (trx) => {
      const grant = await getAccessGrant(trx, binding, grantId);
      if (grant?.machineId !== binding.machineId) return;
      await endAccessGrant(trx, binding, { grantId, reason: 'machine_unreachable', now: clock.now() });
    });
  }

  /** The same machine has a newer connection. */
  replace(): void {
    this.#close(CLOSE.replaced, 'replaced by a newer connection');
  }

  async shutdown(): Promise<void> {
    this.#close(CLOSE.goingAway, 'the api is stopping');
    const force = setTimeout(() => {
      this.#socket.terminate();
    }, 1_000);
    await this.closed;
    clearTimeout(force);
  }

  get #isOpen(): boolean {
    return this.#socket.readyState === WebSocket.OPEN;
  }

  #close(code: number, reason: string): void {
    this.#closeReason ??= reason;
    this.#socket.close(code, reason);
    // A peer that does not answer the close must not keep the socket.
    setTimeout(() => {
      this.#socket.terminate();
    }, 5_000).unref();
  }

  #send(frame: ControlFrame): Promise<boolean> {
    return new Promise((resolve) => {
      if (!this.#isOpen) {
        resolve(false);
        return;
      }
      this.#socket.send(JSON.stringify(frame), (error) => {
        resolve(!error);
      });
    });
  }

  /** Handles frames strictly one after the other. */
  async #work(): Promise<void> {
    this.#storing = true;
    try {
      // What arrived before the runtime disconnected still counts, but nothing after this side gave up.
      while (this.#closeReason === undefined) {
        const data = this.#waiting.shift();
        if (data === undefined) break;
        if (this.#socket.isPaused && this.#waiting.length < MAX_WAITING_FRAMES / 2) this.#socket.resume();
        await this.#handle(data);
      }
    } catch (error) {
      // The runtime still has what was not acknowledged and sends it again on its next connection.
      this.#log.error({ err: error }, 'could not process a runtime frame');
      this.#close(CLOSE.internal, 'internal error');
    } finally {
      this.#storing = false;
    }
  }

  async #handle(data: RawData): Promise<void> {
    let json: unknown;
    try {
      json = JSON.parse((data as Buffer).toString());
    } catch {
      this.#close(CLOSE.policy, 'frame is not JSON');
      return;
    }
    const frame = RuntimeFrame.safeParse(json);
    if (!this.#binding) {
      // Nobody is there any more to receive the next token.
      if (!this.#isOpen) return;
      if (frame.success && frame.data.type === 'hello') await this.#accept(frame.data);
      else await this.#reject(refusalOf(json), undefined);
      return;
    }
    if (!frame.success || frame.data.type === 'hello') {
      // By its problems only: the content belongs to the tenant.
      const problems = frame.error?.issues.map(({ path, code }) => ({ path: path.join('.'), code }));
      this.#log.warn({ problems }, 'runtime broke the protocol');
      this.#close(CLOSE.policy, 'unexpected frame');
      return;
    }
    if (frame.data.type === 'heartbeat') {
      const { working } = frame.data;
      const ready = await ingestHeartbeat(this.#deps.db, this.#binding, working, this.#deps.clock.now());
      if (ready) this.dispatch();
      return;
    }
    if (frame.data.type === 'credentials.request') {
      // Not awaited: events and heartbeats must not wait for a slow source.
      this.#answer(this.#binding, frame.data);
      return;
    }

    if (frame.data.type === 'environment.applied') {
      await this.#environment?.applied(frame.data.revision);
      return;
    }

    if (frame.data.type === 'connector.request') {
      this.#answerConnector(this.#binding, frame.data);
      return;
    }

    if (frame.data.type === 'git.credentials.request') {
      this.#answerGit(this.#binding, frame.data);
      return;
    }

    if (frame.data.type === 'pull_request.request') {
      this.#answerPullRequest(this.#binding, frame.data);
      return;
    }

    if (frame.data.type === 'image.request') {
      this.#answerImage(this.#binding, frame.data);
      return;
    }

    if (frame.data.type === 'skill.request' || frame.data.type === 'plugin.request') {
      this.#answerSkill(this.#binding, frame.data);
      return;
    }

    if (frame.data.type === 'access.failed') {
      await this.#accessFailed(this.#binding, frame.data.grantId);
      return;
    }

    if (frame.data.type === 'machine.report') {
      await ingestMachineReport(this.#deps.db, this.#binding, frame.data, this.#deps.clock.now());
      return;
    }

    if (frame.data.type === 'repository.progress') {
      await noteProgress(this.#deps, this.#binding, frame.data);
      return;
    }

    if (frame.data.type === 'repository.result') {
      await this.#repositoryAnswered(this.#binding, frame.data);
      return;
    }

    if (frame.data.type === 'workspace.result') {
      const { requestId: id, outcome } = frame.data;
      const binding = this.#binding;
      // Whoever asked may have given up, which is no problem.
      await withTenant(this.#deps.db, binding, (trx) =>
        answerWorkspaceRequest(trx, binding, { id, outcome }),
      );
      return;
    }

    if (frame.data.type === 'workspace.report') {
      const { overview } = frame.data;
      const binding = this.#binding;
      await withTenant(this.#deps.db, binding, (trx) =>
        setWorkspaceOverview(trx, binding, binding.sessionId, { overview, now: this.#deps.clock.now() }),
      );
      return;
    }

    if (frame.data.type === 'artifact.offer' || frame.data.type === 'artifact.part') {
      this.#receive((this.#artifacts ??= new ArtifactReceiver(this.#deps, this.#binding)), frame.data);
      return;
    }

    const { turnId } = frame.data;
    const now = this.#deps.clock.now();
    const result = await ingestTurnEvent(this.#deps.db, this.#binding, frame.data, now);
    if (result.status === 'foreign') {
      this.#log.warn({ turnId }, 'runtime sent an event for a turn it was not given');
      this.#close(CLOSE.policy, 'unknown turn');
      return;
    }
    await this.#send({ type: 'turn.ack', turnId, throughSeq: result.throughSeq });
    if (result.status === 'gap') {
      // Reconnecting is how a runtime resends from the last acknowledged event.
      this.#close(CLOSE.policy, 'events are missing');
    } else if (result.dispatch) {
      // The turn may be over, and with it what sources made for it.
      this.#deps.leases.wake();
      this.dispatch();
    }
  }

  /** One after the other, so that a second request finds what the first one read. */
  #answer(binding: RuntimeBinding, { turnId, requestId, kind }: CredentialsRequest): void {
    const reply = (result: CredentialsResult['result']) =>
      this.#send({ type: 'credentials.result', turnId, requestId, result });
    if (this.#requests >= MAX_WAITING_REQUESTS) {
      void reply({ ok: false, error: 'too many requests' });
      return;
    }
    this.#requests++;
    this.#answering = this.#answering.then(async () => {
      try {
        if (this.#isOpen) await reply(await answerCredentialsRequest(this.#deps, binding, { turnId, kind }));
      } catch (error) {
        this.#log.error({ err: error, turnId }, 'could not answer a request for credentials');
        await reply({ ok: false, error: 'the control plane could not read them' });
      } finally {
        this.#requests--;
      }
    });
  }

  /** All at once: a sign-in is renewed by one of them, and the others wait for it. */
  #answerConnector(binding: RuntimeBinding, asked: ConnectorRequest): void {
    const { requestId, connectorId } = asked;
    const reply = (result: ConnectorCredentialResult['result']) =>
      this.#send({ type: 'connector.result', requestId, result });
    if (this.#connectorRequests >= MAX_WAITING_REQUESTS) {
      void reply({ ok: false, ended: false, error: 'too many requests at once' });
      return;
    }
    this.#connectorRequests++;
    void answerConnectorRequest(this.#deps, binding, asked)
      .catch((error: unknown): ConnectorCredentialResult['result'] => {
        this.#log.error({ err: error, connectorId }, 'could not answer a request for access to a connector');
        return { ok: false, ended: false, error: 'the control plane could not get it' };
      })
      .then(reply)
      .finally(() => {
        this.#connectorRequests--;
      });
  }

  /** Like `#answer`, in a line of its own: a slow secret source does not hold up git. */
  #answerGit(binding: RuntimeBinding, { requestId, ...asked }: GitCredentialsRequest): void {
    const reply = (result: GitCredentialsResult['result']) =>
      this.#send({ type: 'git.credentials.result', requestId, result });
    if (this.#gitRequests >= MAX_WAITING_REQUESTS) {
      void reply({ ok: false, problem: 'failed', error: 'too many requests at once' });
      return;
    }
    this.#gitRequests++;
    this.#answeringGit = this.#answeringGit.then(async () => {
      try {
        if (this.#isOpen) await reply(await answerGitCredentialsRequest(this.#deps, binding, asked));
      } catch (error) {
        this.#log.error({ err: error }, 'could not answer a request for git credentials');
        await reply({ ok: false, problem: 'failed', error: 'the control plane could not get them' });
      } finally {
        this.#gitRequests--;
      }
    });
  }

  /** Not awaited, because the host is slow. One at a time is enough for one agent. */
  #answerPullRequest(binding: RuntimeBinding, { requestId, ...asked }: PullRequestRequest): void {
    const reply = (result: PullRequestResult['result']) =>
      this.#send({ type: 'pull_request.result', requestId, result });
    if (this.#pullRequestAsked) {
      void reply({ ok: false, error: 'the last request is not answered yet; try again in a moment' });
      return;
    }
    this.#pullRequestAsked = true;
    void answerPullRequestRequest(this.#deps, binding, asked)
      .catch((error: unknown): PullRequestResult['result'] => {
        this.#log.error({ err: error, turnId: asked.turnId }, 'could not answer about a pull request');
        return { ok: false, error: 'the control plane could not do it' };
      })
      .then(reply)
      .finally(() => {
        this.#pullRequestAsked = false;
      });
  }

  /** A runtime asks for one part at a time, so there is no line for them. */
  #answerImage(binding: RuntimeBinding, { requestId, ...asked }: ImageRequest): void {
    const reply = (result: ImageResult['result']) => this.#send({ type: 'image.result', requestId, result });
    if (this.#imageRequests >= MAX_WAITING_REQUESTS) {
      void reply({ ok: false, error: 'too many requests at once' });
      return;
    }
    this.#imageRequests++;
    void answerImageRequest(this.#deps, binding, asked)
      .catch((error: unknown): ImageResult['result'] => {
        this.#log.error({ err: error, turnId: asked.turnId }, 'could not read an image');
        return { ok: false, error: 'the control plane could not read it' };
      })
      .then(reply)
      .finally(() => {
        this.#imageRequests--;
      });
  }

  /** Like `#answerImage`, for skills and plugins alike. */
  #answerSkill(binding: RuntimeBinding, asked: SkillRequest): void {
    const { requestId } = asked;
    const type = asked.type === 'plugin.request' ? 'plugin.result' : 'skill.result';
    const reply = (result: SkillResult['result']) => this.#send({ type, requestId, result });
    if (this.#skillRequests >= MAX_WAITING_REQUESTS) {
      void reply({ ok: false, error: 'too many requests at once' });
      return;
    }
    this.#skillRequests++;
    const answer =
      asked.type === 'plugin.request'
        ? answerPluginRequest(this.#deps, binding, asked)
        : answerSkillRequest(this.#deps, binding, asked);
    void answer
      .catch((error: unknown): SkillResult['result'] => {
        this.#log.error({ err: error, turnId: asked.turnId }, 'could not read a skill or a plugin');
        return { ok: false, error: 'the control plane could not read it' };
      })
      .then(reply)
      .finally(() => {
        this.#skillRequests--;
      });
  }

  async #accept(hello: Hello): Promise<void> {
    const { db, clock, config } = this.#deps;
    const now = clock.now();
    // One transaction: if any of it fails, the token is still good for another try.
    const accepted = await db.transaction().execute(async (trx) => {
      const consumed = await consumeRuntimeToken(trx, { token: hello.token, now });
      if (!consumed) return undefined;
      const { tokenId, ...binding } = consumed;
      await setTenant(trx, binding);
      await lockSession(trx, binding, binding.sessionId);
      const { machine, connected } = await markRuntimeConnected(trx, binding, now);
      const abilities = {
        access: hello.access ?? [],
        workspace: hello.workspace ?? null,
        takesEnvironment: hello.environment ?? false,
      };
      // What listened before a pause may be gone. The runtime reports what is there right after this.
      await updateMachine(trx, binding, machine.id, { ...abilities, ...(connected && { listening: [] }) });
      const expiresAt = new Date(
        Math.min(machine.lifetimeDeadlineAt.getTime(), now.getTime() + RESUME_TOKEN_MAX_MS),
      );
      // The presented token stays valid until this one comes back: the welcome may get lost.
      const resumeToken = await mintRuntimeToken(trx, binding, {
        machineId: machine.id,
        expiresAt,
        replaces: tokenId,
      });
      await appendAudit(trx, binding, {
        at: now,
        actorUserId: null,
        actorKind: 'runtime',
        action: 'runtime.connected',
        targetType: 'machine',
        targetId: machine.id,
        outcome: 'ok',
        detail: {
          sessionId: binding.sessionId,
          generation: binding.generation,
          runtimeVersion: hello.runtimeVersion.slice(0, 100),
          harnesses: hello.harnesses,
        },
      });
      const order = await announceRuntimeConnection(trx, machine.id);
      const session = await getSession(trx, binding, binding.sessionId);
      const whose = { projectId: session?.projectId, userId: session?.ownerUserId };
      const settings = await loadSettings(trx, binding, config, whose);
      const agentBrowser = settings['access.agentBrowser'].value;
      return { binding, resumeToken, order, agentBrowser };
    });
    if (!accepted) {
      const known = await describeRuntimeToken(db, hello.token);
      const gone = known && (!isLiveMachine(known.machineStatus) || known.machineStatus === 'destroying');
      await this.#reject(gone ? 'machine_gone' : 'bad_token', known);
      return;
    }

    const { binding, resumeToken, order, agentBrowser } = accepted;
    clearTimeout(this.#handshakeTimer);
    this.#binding = binding;
    this.#takesImages = hello.images ?? false;
    this.#hasActivities = hello.activities ?? false;
    this.#takesMessages = hello.messages ?? false;
    this.#hasWorkspace = hello.workspace !== undefined;
    this.#takesSkills = hello.skills ?? false;
    this.#takesPlugins = hello.plugins ?? false;
    this.#takesConnectors = hello.connectors ?? false;
    this.#clonesBetweenTurns = hello.repositories ?? false;
    this.#order = order;
    this.#log = this.#log.child({
      organizationId: binding.organizationId,
      sessionId: binding.sessionId,
      machineId: binding.machineId,
    });
    this.#log.info({ generation: binding.generation }, 'runtime connected');
    if (hello.environment) {
      this.#environment = new MachineEnvironment(
        this.#deps,
        binding,
        (frame) => this.#send(frame),
        this.#log,
      );
    }
    this.#hooks.onBound(this);
    await this.#send({
      type: 'welcome',
      protocol: RUNTIME_PROTOCOL_VERSION,
      sessionId: binding.sessionId,
      generation: binding.generation,
      resumeToken,
      agentBrowser,
      ...(this.#environment && { environment: true }),
    });
    // First, because shells wait for it.
    this.syncEnvironment();
    // Right after a pause the connection before this one was dead, and the page already had its machine back.
    this.openAccess({ repeat: true });
    this.workOnRepository();
    this.askWorkspace({ repeat: true });
    this.dispatch({ reconnected: true, awake: true });
  }

  async #reject(reason: RejectReason, known: RuntimeBinding | undefined): Promise<void> {
    this.#log.warn({ reason, machineId: known?.machineId }, 'runtime rejected');
    // A token nobody issued belongs to no organization, so only the log has it.
    if (known) await this.#audit(known, 'runtime.rejected', 'denied', { reason });
    await this.#send({ type: 'rejected', reason });
    this.#close(CLOSE.policy, reason);
  }

  async #runDispatch(binding: RuntimeBinding): Promise<void> {
    this.#dispatching = true;
    try {
      while (this.#cause && this.#isOpen) {
        const cause = this.#cause;
        this.#cause = undefined;
        const { db, config, secrets, sources, git, clock } = this.#deps;
        const outcome = await sendDue(
          {
            db,
            config,
            secrets,
            sources,
            git,
            clock,
            binding,
            takesImages: this.#takesImages,
            hasActivities: this.#hasActivities,
            takesMessages: this.#takesMessages,
            hasWorkspace: this.#hasWorkspace,
            takesSkills: this.#takesSkills,
            takesPlugins: this.#takesPlugins,
            takesConnectors: this.#takesConnectors,
            now: () => clock.now(),
            send: async (frame) => {
              const sent = await this.#send(frame);
              if (frame.type === 'turn.start') {
                const { turnId, requestId, harness } = frame;
                this.#log.info({ turnId, requestId, harness, sent }, 'turn sent to the machine');
              }
              return sent;
            },
          },
          cause,
        );
        if (outcome === 'gone' && !this.#shutdownSent) {
          this.#shutdownSent = true;
          await this.#send({ type: 'shutdown', reason: 'the machine is being removed' });
        }
      }
    } catch (error) {
      // The next poll tries again.
      this.#log.error({ err: error }, 'could not send what is due');
    } finally {
      this.#dispatching = false;
    }
  }

  async #onClosed(code: number): Promise<void> {
    clearTimeout(this.#handshakeTimer);
    clearInterval(this.#probeTimer);
    this.#hooks.onClosed(this);
    this.#environment?.close();
    void this.#receiving.then(() => this.#artifacts?.close());
    if (!this.#binding) return;
    const reason = this.#closeReason ?? 'closed by the runtime';
    this.#log.info({ code, reason }, 'runtime disconnected');
    // The turn goes on in the machine; the runtime reconnects and delivers the rest.
    await this.#audit(this.#binding, 'runtime.disconnected', 'ok', { code, reason });
  }

  async #audit(
    binding: RuntimeBinding,
    action: string,
    outcome: 'ok' | 'denied',
    detail: Record<string, unknown>,
  ): Promise<void> {
    const { db, clock } = this.#deps;
    const { machineId, sessionId, generation } = binding;
    try {
      await withTenant(db, binding, (trx) =>
        appendAudit(trx, binding, {
          at: clock.now(),
          actorUserId: null,
          actorKind: 'runtime',
          action,
          targetType: 'machine',
          targetId: machineId,
          outcome,
          detail: { sessionId, generation, ...detail },
        }),
      );
    } catch (error) {
      this.#log.error({ err: error, action }, 'could not write an audit entry');
    }
  }
}

const AnyHello = z.object({ type: z.literal('hello'), protocol: z.literal(RUNTIME_PROTOCOL_VERSION) });

/** Why a first frame that is not a valid hello is refused. */
const refusalOf = (json: unknown): RejectReason =>
  AnyHello.safeParse(json).success ? 'bad_token' : 'unsupported_protocol';
