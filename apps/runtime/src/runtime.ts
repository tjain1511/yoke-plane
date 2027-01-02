import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ArtifactReply,
  Attachment,
  MachineAccessKind,
  ControlFrame,
  CredentialsKind,
  EnvironmentSet,
  HarnessKind,
  PullRequestAnswer,
  RepositoryOutcome,
  RepositoryRequest,
  RuntimeFrame,
  TurnEvent,
  TurnRepository,
  TurnStart,
  WorkspaceRequest,
} from '@yoke/contracts';
import { PullRequestAsk } from '@yoke/contracts';
import {
  createTurnControl,
  type LateMessage,
  INTERRUPTED,
  type HarnessAdapter,
  type RenewConnector,
  type RenewedAccess,
  type TurnControl,
  type TurnImage,
} from '@yoke/harness-adapters';
import type { Logger } from 'pino';
import { AccessTunnels } from './access.ts';
import { type ArtifactChannel, OUTPUTS_DIRECTORY, OUTPUTS_VARIABLE } from './artifacts.ts';
import { AgentCommands, type CommandCall, type CommandResult } from './agent-commands.ts';
import { Connection } from './connection.ts';
import { type AwsProfile, writeAwsProfile } from './aws-profile.ts';
import { type CredentialsAnswer, openCredentialEndpoint } from './credential-endpoint.ts';
import { watchForFreeze } from './freeze-watch.ts';
import type { Desktop } from './desktop/desktop.ts';
import type { GitAsk, GitCredentialsAnswer } from './git-credentials.ts';
import { fetchPlugins, fetchSkills, type SkillAnswer } from './skills.ts';
import { fetchImages, type ImageAnswer, ImageFetchError, removeImages } from './images.ts';
import { PortWatch } from './listening-ports.ts';
import { commandFor, repositoryNamed, runPullRequestCommand } from './pull-request-command.ts';
import { AgentProcesses, WORKDIR_VARIABLE } from './processes.ts';
import type { Redactor } from './redactor.ts';
import { SessionEnvironment } from './session-environment.ts';
import { CloneFailedError, SessionRepositories, untilAborted } from './repository.ts';
import { unavailableNote } from './unavailable-note.ts';
import { DEFAULT_SPOOL_LIMITS, TurnSpool, type SpoolLimits } from './spool.ts';
import { runTurn, type RunTurnOptions } from './turn-runner.ts';
import { Workspace } from './workspace.ts';

export interface RuntimeOptions {
  controlPlaneUrl: string;
  token: string;
  runtimeVersion: string;
  workdir: string;
  /** Of the user of the session, whose shells load its values. Missing: their files are left alone. */
  home?: string | undefined;
  harnesses: HarnessKind[];
  /** What interactive access this machine can offer. */
  access: MachineAccessKind[];
  /** Its display is also for what the agent starts. */
  desktop?: Desktop;
  getAdapter: (kind: HarnessKind) => HarnessAdapter;
  redactor: Redactor;
  log: Logger;
  /** Other machines run in the same system, as with the local provider. */
  sharedHost?: boolean;
  /** How often to look for ports that something listens on. */
  portPollMs?: number;
  heartbeatIntervalMs?: number;
  backoff?: { minMs: number; maxMs: number };
  spoolLimits?: SpoolLimits;
  interruptGraceMs?: number;
  /** How long `stop` waits for the active turn to end and for its events to be acknowledged. */
  stopGraceMs?: number;
}

interface Turn {
  id: string;
  spool: TurnSpool;
  /** Last sequence number sent on the current connection. */
  sentSeq: number;
  finished: boolean;
  /** Continues a turn that waits for room in its spool. */
  onRoom: (() => void) | undefined;
}

/** A turn with everything around it, such as what became of the repository. */
interface SessionTurn extends RunTurnOptions {
  emit: (event: TurnEvent) => Promise<void>;
}

/** For the turn, with variables for everything that runs in it. */
type Introduced = Pick<RunTurnOptions, 'note' | 'toolPath'> & { env: Record<string, string> };

type TurnMessage = Extract<ControlFrame, { type: 'turn.message' }>;

interface ActiveTurn {
  turnId: string;
  control: TurnControl;
  harness: HarnessKind;
  log: Logger;
  /** Messages on their way to the agent, and the IDs of all that came. */
  messages: Promise<unknown>;
  known: Set<string>;
  /** The main agent has nothing to do. */
  resting: boolean;
  /** The subagents that run. */
  agents: Set<string>;
}

const rests = (event: TurnEvent): boolean => event.type === 'agent.state' && event.state === 'waiting';
function noteWork(active: ActiveTurn, event: TurnEvent): void {
  if (event.type === 'agent.state') active.resting = event.state === 'waiting';
  if (event.type === 'activity.started' && event.activity.kind === 'subagent') {
    active.agents.add(event.activity.id);
  }
  if (event.type === 'activity.ended') active.agents.delete(event.activityId);
}

/** How many finished turns to recognise when the control plane repeats a `turn.start`. */
const REMEMBERED_TURNS = 1_000;

/** Longer than the control plane takes to ask a source. */
const CREDENTIALS_TIMEOUT_MS = 20_000;
/** Longer than the control plane takes to renew an account and ask its host. */
const GIT_CREDENTIALS_TIMEOUT_MS = 45_000;
/** Longer than the host takes to open one. */
/** A program of the vendor renews it, after one that does so already. */
const CONNECTOR_TIMEOUT_MS = 75_000;
const PULL_REQUEST_TIMEOUT_MS = 60_000;
/** For one part of an image. */
const IMAGE_TIMEOUT_MS = 15_000;
/** For one part of an artifact, on the way up. */
const ARTIFACT_TIMEOUT_MS = 20_000;
/** For what a turn left behind. The turn is over for the person only after that. */
const AFTER_TURN_LIMIT_MS = 45_000;
const SKILL_TIMEOUT_MS = 15_000;

/** The same for every harness: a command that is on the PATH of its shell. */
const BROWSER_NOTE = `[${[
  'Environment of this session, not written by the person: Use agent-browser for browser tasks.',
  'It controls the browser visible in Desktop, including signed-in tabs. agent-browser snapshot reads the page, with -i only',
  'what can be clicked or filled in. agent-browser tab new <url> opens a tab, agent-browser tab t2 goes to the tab t2.',
  'The first command installs the browser, which can take some minutes: let it run, and run it again when it says so.',
  'Never type passwords or codes, and do not try to solve a captcha: run agent-browser ask-person "what you need",',
  'and the person does it in Desktop. When a command says that a person has the browser, run it again later.',
].join(' ')}]`;

/** The gateway's address carries a token in its query. */
const queryValues = (url: string | null): string[] =>
  url === null ? [] : [...new URL(url).searchParams.values()];

/** Connects to the control plane and runs the turns it sends, one at a time. */
export class Runtime {
  /** Resolves when the runtime has stopped, by request of either side. */
  readonly done: Promise<void>;
  readonly #options: RuntimeOptions;
  readonly #connection: Connection;
  readonly #tunnels: AccessTunnels;
  readonly #ports: PortWatch;
  readonly #environment: SessionEnvironment;
  /** Turns with unacknowledged events, oldest first. */
  readonly #turns = new Map<string, Turn>();
  readonly #seenTurns = new Set<string>();
  #active: ActiveTurn | undefined;
  /** Processes of the active turn that wait for credentials, by request. */
  readonly #asking = new Map<string, (answer: CredentialsAnswer) => void>();
  /** The same for git, which people at a terminal use between turns too. */
  readonly #gitAsking = new Map<string, (answer: GitCredentialsAnswer) => void>();
  /** The harness of the active turn, which waits for another access to a connector. */
  readonly #connectorAsking = new Map<string, (answer: RenewedAccess) => void>();
  /** Commands of the active turn that wait for the control plane, by request. */
  readonly #pullRequestAsking = new Map<string, (answer: PullRequestAnswer) => void>();
  readonly #commands: AgentCommands;
  /** Whose pull requests the commands of the active turn are about. */
  #commandTurn: { turnId: string; repositories: readonly TurnRepository[] } | undefined;
  /** Parts of images that are on their way. Null: ask again. */
  readonly #imageAsking = new Map<string, (answer: ImageAnswer) => void>();
  /** Files on their way to the control plane. Null: offer it again. */
  readonly #artifactAsking = new Map<string, (answer: ArtifactReply | null) => void>();
  /** The same for skills and plugins. */
  readonly #skillAsking = new Map<string, (answer: SkillAnswer) => void>();
  readonly #repositories: SessionRepositories;
  readonly #workspace: Workspace;
  /** Ends with the last thing that somebody asked of the repository. A turn waits for it. */
  #repositoryWork: Promise<void> = Promise.resolve();
  #repositoryClones: Promise<unknown> = Promise.resolve();
  /** Answers about it that could not be sent, until the next connection. */
  readonly #unsentResults: string[] = [];
  /** The last report about the workspace, and whether the control plane has it. */
  #overview: { text: string; sent: boolean } | undefined;
  #toldOfBrowser = false;
  /** Its secrets stay known until the next turn, because files can have them. */
  #lastTurnId: string | undefined;
  #heartbeat: NodeJS.Timeout | undefined;
  #stopFreezeWatch: (() => void) | undefined;
  /** Before the first turn, what an earlier process cloned is found again. */
  #resumed: Promise<void> = Promise.resolve();
  #pumping = false;
  #stopping: Promise<void> | undefined;
  #onDrained: (() => void) | undefined;
  #resolveDone!: () => void;

  constructor(options: RuntimeOptions) {
    this.#options = options;
    this.done = new Promise((resolve) => {
      this.#resolveDone = resolve;
    });
    this.#repositories = new SessionRepositories({
      workdir: options.workdir,
      ask: (ask) => this.#askForGitCredentials(ask),
      log: options.log,
    });
    this.#workspace = new Workspace({
      workdir: options.workdir,
      redactor: options.redactor,
      log: options.log,
      directory: () => this.#repositories.directory,
      baseOf: (directory) => this.#repositories.baseOf(directory),
      openArtifact: () => this.#openArtifact(),
      processes: new AgentProcesses(options.workdir),
      getAdapter: options.getAdapter,
      readOutput: (turnId, activityId, maxBytes) =>
        this.#active?.turnId === turnId ? this.#active.control.readOutput(activityId, maxBytes) : undefined,
    });
    this.#commands = new AgentCommands(join(options.workdir, '.yoke', 'git'), (call) =>
      this.#runCommand(call),
    );
    this.#environment = new SessionEnvironment({
      workdir: options.workdir,
      home: options.home,
      redactor: options.redactor,
      log: options.log,
      askForAws: () => this.#askForCredentials(null, 'aws'),
    });
    this.#tunnels = new AccessTunnels({
      controlPlaneUrl: options.controlPlaneUrl,
      workdir: () => this.#repositories.directory,
      shellEnv: this.#harnessEnv(),
      environment: async () => {
        await this.#environment.ready();
        return this.#environment.variables;
      },
      desktop: options.desktop,
      log: options.log,
      onFailed: (grantId) => {
        const frame: RuntimeFrame = { type: 'access.failed', grantId };
        void this.#connection.send(JSON.stringify(frame));
      },
    });
    this.#ports = new PortWatch({
      ...(options.sharedHost && { sharedHost: { workdir: options.workdir } }),
      ...(options.portPollMs !== undefined && { pollMs: options.portPollMs }),
      onChange: () => {
        this.#report();
      },
    });
    options.desktop?.onBrowserChange(() => {
      this.#report();
    });
    this.#connection = new Connection({
      controlPlaneUrl: options.controlPlaneUrl,
      token: options.token,
      runtimeVersion: options.runtimeVersion,
      harnesses: options.harnesses,
      access: options.access,
      log: options.log,
      backoff: options.backoff ?? { minMs: 250, maxMs: 10_000 },
      onReady: ({ agentBrowser, environment }) => {
        // First, because whoever opens a shell now waits for it.
        if (environment) this.#environment.expect();
        this.#options.desktop?.letAgentBrowse(agentBrowser !== false);
        // The previous connection may have lost anything that was not acknowledged.
        for (const turn of this.#turns.values()) turn.sentSeq = turn.spool.ackedSeq;
        for (const resolve of this.#imageAsking.values()) resolve(null);
        for (const resolve of this.#artifactAsking.values()) resolve(null);
        for (const resolve of this.#skillAsking.values()) resolve(null);
        this.#sendHeartbeat();
        this.#report();
        for (const result of this.#unsentResults.splice(0)) void this.#connection.send(result);
        this.#sendOverview();
        void this.#pump();
      },
      onFrame: (frame) => {
        this.#handle(frame);
      },
      onRejected: (reason) => {
        void this.stop(`rejected by the control plane: ${reason}`);
      },
    });
  }

  start(): void {
    // Left by a runtime process that crashed; its turns are lost.
    rmSync(this.#spoolDir, { recursive: true, force: true });
    rmSync(this.#imagesDir, { recursive: true, force: true });
    rmSync(this.#awsDir, { recursive: true, force: true });
    this.#environment.start();
    this.#resumed = this.#repositories.resume();
    this.#connection.start();
    this.#ports.start();
    this.#heartbeat = setInterval(() => {
      this.#sendHeartbeat();
      this.#connection.probe();
      this.#environment.check(this.#connection.ready);
    }, this.#options.heartbeatIntervalMs ?? 5_000);
    // At some providers a pause cuts every connection without telling either side. Missed pongs would
    // show it only after 15 seconds, while a turn that was sent to the old connection waits.
    this.#stopFreezeWatch = watchForFreeze((frozenMs) => {
      this.#options.log.info({ frozenMs }, 'the machine was frozen, connecting again');
      // They were taken away before it, unless that failed. Who may have them is asked again.
      void this.#environment.clear('the machine slept');
      this.#connection.renew();
    });
  }

  /** Interrupts the active turn, gives its last events a moment to be delivered, and disconnects. */
  stop(reason: string): Promise<void> {
    this.#stopping ??= this.#stop(reason);
    return this.#stopping;
  }

  get #spoolDir(): string {
    return join(this.#options.workdir, '.yoke', 'spool');
  }

  get #imagesDir(): string {
    return join(this.#options.workdir, '.yoke', 'images');
  }

  get #awsDir(): string {
    return join(this.#options.workdir, '.yoke', 'aws');
  }

  async #stop(reason: string): Promise<void> {
    this.#options.log.info({ reason }, 'stopping');
    this.#active?.control.interrupt();
    const tunnels = this.#tunnels.close();
    let graceTimer: NodeJS.Timeout | undefined;
    const grace = new Promise<void>((resolve) => {
      graceTimer = setTimeout(resolve, this.#options.stopGraceMs ?? 3_000);
    });
    const drained = new Promise<void>((resolve) => {
      this.#onDrained = resolve;
    });
    this.#checkDrained();
    await Promise.race([drained, grace]);
    clearTimeout(graceTimer);
    clearInterval(this.#heartbeat);
    this.#ports.stop();
    this.#stopFreezeWatch?.();
    await tunnels;
    await this.#options.desktop?.close();
    await this.#repositories.close();
    await this.#commands.close();
    await this.#environment.close().catch((error: unknown) => {
      this.#options.log.error({ err: error }, 'could not remove the values of the session');
    });
    await this.#connection.stop();
    for (const turn of this.#turns.values()) turn.spool.close();
    this.#turns.clear();
    this.#resolveDone();
  }

  #checkDrained(): void {
    if (!this.#active && this.#turns.size === 0) this.#onDrained?.();
  }

  #handle(frame: Exclude<ControlFrame, { type: 'welcome' | 'rejected' }>): void {
    switch (frame.type) {
      case 'turn.start':
        this.#startTurn(frame);
        break;
      case 'turn.ack':
        this.#ack(frame.turnId, frame.throughSeq);
        break;
      case 'approval.resolve':
        if (this.#active?.turnId === frame.turnId) {
          if (frame.toolRules) this.#active.control.changeRules(frame.toolRules);
          this.#active.control.resolveApproval(frame.approvalId, frame.decision, frame.answers);
        }
        break;
      case 'activity.stop':
        if (this.#active?.turnId === frame.turnId) this.#active.control.stopActivity(frame.activityId);
        break;
      case 'turn.interrupt':
        if (this.#active?.turnId !== frame.turnId) break;
        if (frame.keepBackground) this.#active.control.pause();
        else this.#active.control.interrupt();
        break;
      case 'turn.message':
        this.#sendMessage(frame);
        break;
      case 'activity.message':
        if (this.#active?.turnId === frame.turnId) {
          this.#active.control.messageActivity(frame.activityId, { id: frame.messageId, text: frame.text });
        }
        break;
      case 'credentials.result':
        this.#asking.get(frame.requestId)?.(frame.result);
        break;
      case 'environment.set':
        void this.#applyEnvironment(frame);
        break;
      case 'git.credentials.result':
        this.#gitAsking.get(frame.requestId)?.(frame.result);
        break;
      case 'connector.result':
        this.#connectorAsking.get(frame.requestId)?.(frame.result);
        break;
      case 'pull_request.result':
        this.#pullRequestAsking.get(frame.requestId)?.(frame.result);
        break;
      case 'image.result':
        this.#imageAsking.get(frame.requestId)?.(frame.result);
        break;
      case 'skill.result':
      case 'plugin.result':
        this.#skillAsking.get(frame.requestId)?.(frame.result);
        break;
      case 'access.open':
        if (!this.#stopping) this.#tunnels.open(frame);
        break;
      case 'repository.request':
        this.#workOnRepository(frame);
        break;
      case 'workspace.request':
        void this.#answerAboutWorkspace(frame);
        break;
      case 'artifact.reply':
        this.#artifactAsking.get(frame.requestId)?.(frame.reply);
        break;
      case 'shutdown':
        void this.stop(`shutdown: ${frame.reason}`);
        break;
    }
  }

  async #applyEnvironment(frame: EnvironmentSet): Promise<void> {
    if (this.#stopping) return;
    try {
      await this.#environment.apply(frame);
    } catch {
      // It is in the log. Without an answer the control plane knows that values may still be there.
      return;
    }
    const applied: RuntimeFrame = { type: 'environment.applied', revision: frame.revision };
    await this.#connection.send(JSON.stringify(applied));
  }

  /** To the agent of the turn that runs, in the order in which they came. */
  #sendMessage({ turnId, messageId: id, text, images, choice }: TurnMessage): void {
    const active = this.#active;
    if (active?.turnId !== turnId || active.known.has(id)) return;
    active.known.add(id);
    const { control, harness, log } = active;
    const read = async (): Promise<LateMessage> => {
      if (!images || images.items.length === 0) return { id, text, choice };
      const directory = join(this.#imagesDir, turnId, images.turnId);
      const of = { turnId: images.turnId, harness };
      try {
        return {
          id,
          text,
          choice,
          images: await this.#fetchImages(of, images.items, directory, control.signal),
        };
      } catch (error) {
        log.error({ err: error }, 'could not fetch the images of a message');
        // The agent can say so. A turn of its own would have to wait for all that runs.
        return { id, choice, text: `${text}\n\n(The images of this message could not be read.)`.trim() };
      }
    };
    // A commit or a push that somebody asked for before comes first, as for a turn.
    active.messages = Promise.all([active.messages, this.#repositoryWork])
      .then(read)
      .then((message) => {
        control.sendMessage(message);
      });
  }

  #startTurn(start: TurnStart): void {
    const { turnId } = start;
    // Delivery is at least once: a repeat must not run the turn again.
    if (this.#stopping || this.#seenTurns.has(turnId)) return;
    this.#seenTurns.add(turnId);
    if (this.#seenTurns.size > REMEMBERED_TURNS) {
      for (const oldest of this.#seenTurns) {
        this.#seenTurns.delete(oldest);
        break;
      }
    }

    const { redactor, workdir, getAdapter, spoolLimits, interruptGraceMs } = this.#options;
    const turn: Turn = {
      id: turnId,
      spool: new TurnSpool(join(this.#spoolDir, `${turnId}.frames`), spoolLimits ?? DEFAULT_SPOOL_LIMITS),
      sentSeq: 0,
      finished: false,
      onRoom: undefined,
    };
    this.#turns.set(turnId, turn);
    if (this.#active) {
      turn.finished = true;
      this.#emit(turn, { type: 'turn.failed', error: 'another turn is already running' });
      return;
    }

    const log = this.#options.log.child({ turnId, requestId: start.requestId, harness: start.harness });
    const control = createTurnControl();
    if (this.#lastTurnId !== undefined) redactor.forget(this.#lastTurnId);
    this.#lastTurnId = turnId;
    redactor.remember(turnId, [
      ...Object.values(start.secretEnv),
      ...queryValues(start.gatewayUrl),
      ...(start.connectors ?? []).flatMap(({ credential }) => this.#secretsIn(start.harness, credential)),
    ]);
    log.info('turn started');
    let reporting = Promise.resolve();
    const logged = (error: unknown) => {
      log.error({ err: error }, 'could not tell how the workspace is');
    };
    const env = {
      [WORKDIR_VARIABLE]: workdir,
      ...(start.workspace?.maxArtifactBytes && { [OUTPUTS_VARIABLE]: join(workdir, OUTPUTS_DIRECTORY) }),
    };
    void this.#runWithSkills({
      start,
      workdir,
      env,
      renewConnector: (connector, refused) => this.#askForConnector(start, connector, refused),
      control,
      getAdapter,
      interruptGraceMs: interruptGraceMs ?? 10_000,
      log,
      emit: async (event) => {
        // The control plane takes nothing for a turn after its closing event.
        if (start.workspace && (event.type === 'turn.completed' || event.type === 'turn.failed')) {
          await reporting;
          await this.#reportWorkspace(turnId, start.workspace.maxArtifactBytes);
        }
        this.#emit(turn, event);
        if (this.#active?.turnId === turnId) noteWork(this.#active, event);
        // What runs on can take for ever, and people look at the files now.
        if (start.workspace && rests(event)) {
          const { maxArtifactBytes } = start.workspace;
          reporting = reporting.then(() => this.#reportWorkspace(turnId, maxArtifactBytes)).catch(logged);
        }
        // Backpressure: the harness is not read again until the control plane catches up.
        if (turn.spool.full) {
          await new Promise<void>((resolve) => {
            turn.onRoom = resolve;
          });
        }
      },
    })
      .catch((error: unknown) => {
        log.error({ err: error }, 'turn could not be recorded');
      })
      .then(() => {
        log.info('turn ended');
        turn.finished = true;
        this.#active = undefined;
        this.#options.desktop?.turnEnded();
        this.#sendHeartbeat();
        // The first turn clones the repository, after which people start in it.
        this.#report();
        this.#release(turn);
      });
    this.#active = {
      ...{ turnId, control, harness: start.harness, log },
      ...{ messages: Promise.resolve(), known: new Set(), resting: false, agents: new Set() },
    };
    this.#sendHeartbeat();
  }

  /** The turn, with the skills and plugins that the session has now, as far as the machine can get them. */
  async #runWithSkills(options: SessionTurn): Promise<void> {
    const { start, control, emit, log } = options;
    const { turnId } = start;
    const directory = join(this.#options.workdir, '.yoke');
    const common = { signal: control.signal, log, silence: { over: false } };
    const fetched = await (async () => ({
      skills: await fetchSkills({
        skills: start.skills ?? [],
        directory: join(directory, 'skills'),
        ask: (skillVersionId, offset) =>
          this.#askForSkill({ type: 'skill.request', turnId, skillVersionId, offset }),
        ...common,
      }),
      plugins: await fetchPlugins({
        plugins: start.plugins ?? [],
        directory: join(directory, 'plugins'),
        ask: (pluginVersionId, offset) =>
          this.#askForSkill({ type: 'plugin.request', turnId, pluginVersionId, offset }),
        ...common,
      }),
    }))().catch((error: unknown) => {
      if (control.signal.aborted) return INTERRUPTED;
      throw error;
    });
    if (typeof fetched === 'string') return emit({ type: 'turn.failed', error: fetched });
    const { skills, plugins } = fetched;
    const missing = [
      ...skills.missing.map((one) => ({ kind: 'skill' as const, ...one })),
      ...plugins.missing.map((one) => ({ kind: 'plugin' as const, ...one })),
    ];
    // An older control plane would not understand it.
    if (start.unavailable && (missing.length > 0 || start.reportPackages)) {
      const named = missing.map(({ kind, name, reason }) => ({ kind, name, reason }));
      await emit({ type: 'packages.reported', missing: named });
    }
    return this.#runWithImages({
      ...options,
      start: {
        ...start,
        unavailable: [
          ...(start.unavailable ?? []),
          ...missing.map((one) => ({ ...one, code: 'unavailable' as const })),
        ],
      },
      skills: skills.packages,
      plugins: plugins.packages,
    });
  }

  async #askForSkill(
    asked: { turnId: string; offset: number } & (
      { type: 'skill.request'; skillVersionId: string } | { type: 'plugin.request'; pluginVersionId: string }
    ),
  ): Promise<SkillAnswer> {
    if (!this.#connection.ready) return null;
    const requestId = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    const answer = await new Promise<SkillAnswer>((resolve) => {
      this.#skillAsking.set(requestId, resolve);
      timer = setTimeout(() => {
        resolve(null);
      }, SKILL_TIMEOUT_MS);
      const frame: RuntimeFrame = { requestId, ...asked };
      void this.#connection.send(JSON.stringify(frame));
    });
    clearTimeout(timer);
    this.#skillAsking.delete(requestId);
    return answer;
  }

  /** The turn, with the images of its message in files for as long as it runs. */
  async #runWithImages(options: SessionTurn): Promise<void> {
    const { start, control, emit, log } = options;
    const { turnId, images = [] } = start;
    const directory = join(this.#imagesDir, turnId);
    const cleanUp = () =>
      removeImages(directory).catch((error: unknown) => {
        log.warn({ err: error }, 'could not delete the images of the turn');
      });
    /** Before the end is said: the next turn can arrive right after it, and this one has to be over. */
    const emitClean: SessionTurn['emit'] = async (event) => {
      if (event.type === 'turn.completed' || event.type === 'turn.failed') await cleanUp();
      await emit(event);
    };
    try {
      if (images.length === 0) {
        await this.#runTurn({ ...options, emit: emitClean });
        return;
      }
      const files = await this.#fetchImages(start, images, directory, control.signal).catch(
        (error: unknown) => {
          if (control.signal.aborted) return INTERRUPTED;
          log.error({ err: error }, 'could not fetch the images of the message');
          if (error instanceof ImageFetchError) return error.message;
          return 'the images of the message could not be stored on the machine';
        },
      );
      if (typeof files === 'string') await emitClean({ type: 'turn.failed', error: files });
      else await this.#runTurn({ ...options, emit: emitClean, images: files });
    } catch (error) {
      await cleanUp();
      throw error;
    }
  }

  async #fetchImages(
    { turnId, harness }: Pick<TurnStart, 'turnId' | 'harness'>,
    images: readonly Attachment[],
    directory: string,
    signal: AbortSignal,
  ): Promise<TurnImage[]> {
    if (!this.#options.getAdapter(harness).capabilities().images) {
      throw new ImageFetchError('this harness cannot take images');
    }
    const ask = (attachmentId: string, offset: number) => this.#askForImage({ turnId, attachmentId, offset });
    return fetchImages({ images, directory, ask, signal });
  }

  async #askForImage(asked: { turnId: string; attachmentId: string; offset: number }): Promise<ImageAnswer> {
    if (!this.#connection.ready) return null;
    const requestId = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    const answer = await new Promise<ImageAnswer>((resolve) => {
      this.#imageAsking.set(requestId, resolve);
      timer = setTimeout(() => {
        resolve(null);
      }, IMAGE_TIMEOUT_MS);
      const frame: RuntimeFrame = { type: 'image.request', requestId, ...asked };
      void this.#connection.send(JSON.stringify(frame));
    });
    clearTimeout(timer);
    this.#imageAsking.delete(requestId);
    return answer;
  }

  /** `runTurn`, in the first repository of the session when it has any. */
  async #runTurn(options: SessionTurn): Promise<void> {
    const { start, control, emit, log } = options;
    const { harnessSessionId, repository, gitHosts = [] } = start;
    const repositories = start.repositories ?? (repository ? [repository] : []);
    const outputs = start.workspace?.maxArtifactBytes ? join(options.workdir, OUTPUTS_DIRECTORY) : undefined;
    await this.#resumed;
    if (repositories.length === 0 && gitHosts.length === 0 && !this.#repositories.isUsed) {
      const note = await this.#repositories.noteFor({ repositories, gitHosts, missing: [], outputs }, start);
      return this.#runWithCredentials({ ...options, ...(note !== undefined && { note }) });
    }
    const { signal } = control;
    // A commit, a push or a clone that somebody asked for before this turn comes first.
    const before = Promise.all([this.#repositoryWork, this.#repositoryClones]);
    const missing = await untilAborted(before, signal)
      .then(() => this.#repositories.prepare(repositories, { harnessSessionId, emit, signal }))
      .catch((error: unknown) => {
        if (signal.aborted) return INTERRUPTED;
        if (error instanceof CloneFailedError) return error.message;
        log.error({ err: error }, 'could not prepare the repositories');
        return 'the repositories of the session could not be prepared';
      });
    if (typeof missing === 'string') return emit({ type: 'turn.failed', error: missing });
    const known = await this.#introduce(start, { repositories, gitHosts, missing, outputs }).catch(
      (error: unknown): Introduced => {
        // The turn can do without: it is told less, and git works anyway.
        log.error({ err: error }, 'could not prepare the commands of the agent');
        return { env: {} };
      },
    );
    const { env, ...told } = known;
    let telling = Promise.resolve();
    await this.#runWithCredentials({
      ...options,
      ...told,
      // Somebody who configures git for the session with the same variables means all of it.
      ...(!('GIT_CONFIG_COUNT' in start.secretEnv) && {
        start: { ...start, secretEnv: { ...env, ...start.secretEnv } },
      }),
      workdir: this.#repositories.directory,
      stateDir: options.workdir,
      emit: async (event) => {
        // The control plane takes nothing for a turn after its closing event.
        if (event.type === 'turn.completed' || event.type === 'turn.failed') {
          this.#commandTurn = undefined;
          await telling;
          for (const change of await this.#repositories.afterTurn()) await emit(change);
        }
        await emit(event);
        if (rests(event)) {
          telling = telling
            .then(async () => {
              for (const change of await this.#repositories.afterTurn()) await emit(change);
            })
            .catch((error: unknown) => {
              log.error({ err: error }, 'could not tell what changed in the repositories');
            });
        }
      },
    });
  }

  /** What the agent finds on the machine for its repositories, and what it is told about that. */
  async #introduce(
    { turnId, harnessSessionId, input }: TurnStart,
    about: Parameters<SessionRepositories['noteFor']>[0],
  ): Promise<Introduced> {
    const { repositories, gitHosts } = about;
    const canOpen = repositories.filter((one) => one.authenticated && one.agentPullRequests === true);
    for (const { host } of canOpen) await this.#commands.offer(commandFor(host).command);
    if (canOpen.length > 0) this.#commandTurn = { turnId, repositories };
    const env = await this.#repositories.reach(gitHosts);
    const note = await this.#repositories.noteFor(about, { harnessSessionId, input });
    return {
      env,
      ...(note !== undefined && { note }),
      ...(canOpen.length > 0 && { toolPath: [this.#commands.path] }),
    };
  }

  async #runCommand(call: CommandCall): Promise<CommandResult> {
    const { command, cwd } = call;
    const turn = this.#commandTurn;
    if (!turn) return { other: true, hint: `${command}: only the agent can use it, while it works` };
    const { turnId, repositories } = turn;
    const repository =
      repositoryNamed(call, repositories) ??
      (await this.#repositories.around(cwd, repositories)) ??
      (repositories.length === 1 ? repositories[0] : undefined);
    const names = repositories.map(({ fullName }) => fullName);
    const refuse = (why: string) => ({ code: 1, stdout: '', stderr: `${command}: ${why}\n` });
    if (!repository)
      return refuse(`run it in the directory of a repository of this session: ${names.join(', ')}`);
    const { id, fullName, cloneUrl } = repository;
    if (!repository.authenticated) {
      return refuse(`${fullName} was cloned without a git account, so nothing can be opened there`);
    }
    const target = {
      ...{ fullName, names, url: cloneUrl.replace(/\.git$/, '') },
      changes: () => this.#repositories.changes(repository),
    };
    return runPullRequestCommand(call, target, (ask) => this.#askAboutPullRequest(turnId, ask, id));
  }

  /** The control plane holds the account, so it asks the host. It decides anew each time. */
  async #askAboutPullRequest(
    turnId: string,
    wanted: PullRequestAsk,
    repositoryId: string | undefined,
  ): Promise<PullRequestAnswer> {
    // The control plane would end the connection over anything that is not as agreed.
    const ask = PullRequestAsk.safeParse(wanted);
    if (!ask.success) {
      const [issue] = ask.error.issues;
      return {
        ok: false,
        error: `${issue?.path.join('.') ?? 'the request'}: ${issue?.message ?? 'not valid'}`,
      };
    }
    if (!this.#connection.ready) return { ok: false, error: 'the control plane cannot be reached now' };
    const requestId = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    const answer = await new Promise<PullRequestAnswer>((resolve) => {
      this.#pullRequestAsking.set(requestId, resolve);
      timer = setTimeout(() => {
        const error = 'there was no answer in time; look with `view` before you try again';
        resolve({ ok: false, error });
      }, PULL_REQUEST_TIMEOUT_MS);
      const redacted = this.#options.redactor.value(ask.data);
      const frame: RuntimeFrame = {
        ...{ type: 'pull_request.request', requestId, turnId, ask: redacted },
        ...(repositoryId !== undefined && { repositoryId }),
      };
      void this.#connection.send(JSON.stringify(frame));
    });
    clearTimeout(timer);
    this.#pullRequestAsking.delete(requestId);
    return answer;
  }

  /** One after the other, in the order in which they were asked for. */
  #workOnRepository(request: RepositoryRequest): void {
    const { requestId, repositoryId, action, author, maxSeconds } = request;
    if (this.#stopping) return;
    const signal = AbortSignal.timeout(maxSeconds * 1_000);
    const perform = async (): Promise<RepositoryOutcome> => {
      await this.#resumed;
      if (action.kind === 'clone') {
        const { repository } = request;
        if (repository) {
          return this.#repositories.add(repository, signal, async (progress) => {
            // Old news is no use after a new connection.
            if (repositoryId === undefined || !this.#connection.ready) return;
            const frame: RuntimeFrame = { type: 'repository.progress', repositoryId, ...progress };
            await this.#connection.send(JSON.stringify(frame));
          });
        }
        return { ok: false, problem: 'failed', error: 'the request does not say what to clone' };
      }
      if (action.kind === 'forget') {
        return this.#repositories.forget(repositoryId ?? '', action.deleteFiles, signal);
      }
      const changesIt = action.kind === 'commit' || action.kind === 'push';
      // A command that only runs on, such as a server, is no reason to wait.
      if (changesIt && this.#active && !(this.#active.resting && this.#active.agents.size === 0)) {
        return {
          ok: false,
          problem: 'busy',
          error: 'the agent is working; wait until it is done, or stop it',
        };
      }
      return this.#repositories.perform(action, { repositoryId, author, signal });
    };
    const answer = async () => {
      const outcome = this.#options.redactor.value(await perform());
      const frame: RuntimeFrame = { type: 'repository.result', requestId, outcome };
      const text = JSON.stringify(frame);
      if (this.#connection.ready) await this.#connection.send(text);
      else this.#unsentResults.push(text);
    };
    const work = (before: Promise<unknown>) =>
      before.then(answer).catch((error: unknown) => {
        this.#options.log.error({ err: error, action: action.kind }, 'could not answer about the repository');
      });
    // A clone can take minutes, in which people look at the other repositories.
    if (action.kind === 'clone') this.#repositoryClones = work(this.#repositoryClones);
    else this.#repositoryWork = work(this.#repositoryWork);
  }

  async #answerAboutWorkspace({ requestId, task, maxSeconds }: WorkspaceRequest): Promise<void> {
    if (this.#stopping) return;
    await this.#resumed;
    const outcome = await this.#workspace.answer({ task, maxSeconds });
    const frame: RuntimeFrame = { type: 'workspace.result', requestId, outcome };
    // Whoever asked waits for seconds only, so an answer without a connection is dropped.
    await this.#connection.send(JSON.stringify(frame));
  }

  async #reportWorkspace(turnId: string, maxArtifactBytes: number | null): Promise<void> {
    if (this.#stopping) return;
    const overview = await this.#workspace.afterTurn(turnId, maxArtifactBytes, AFTER_TURN_LIMIT_MS);
    if (!overview) return;
    const frame: RuntimeFrame = { type: 'workspace.report', overview };
    const text = JSON.stringify(frame);
    if (this.#overview?.text !== text) this.#overview = { text, sent: false };
    this.#sendOverview();
  }

  #sendOverview(): void {
    if (!this.#overview || this.#overview.sent || !this.#connection.ready) return;
    this.#overview.sent = true;
    void this.#connection.send(this.#overview.text);
  }

  #openArtifact(): ArtifactChannel {
    const requestId = randomUUID();
    const ask = async (frame: RuntimeFrame): Promise<ArtifactReply | null> => {
      if (!this.#connection.ready) return null;
      let timer: NodeJS.Timeout | undefined;
      const reply = await new Promise<ArtifactReply | null>((resolve) => {
        this.#artifactAsking.set(requestId, resolve);
        timer = setTimeout(resolve, ARTIFACT_TIMEOUT_MS, null);
        void this.#connection.send(JSON.stringify(frame));
      });
      clearTimeout(timer);
      return reply;
    };
    return {
      offer: (offer) => ask({ type: 'artifact.offer', requestId, ...offer }),
      part: (part) => ask({ type: 'artifact.part', requestId, ...part }),
      close: () => this.#artifactAsking.delete(requestId),
    };
  }

  /** A vendor's program that a person starts uses the configuration of the turns (ADR 0053). */
  #harnessEnv(): Record<string, string> {
    const { harnesses, getAdapter, workdir } = this.#options;
    const variables = harnesses.map((kind) => getAdapter(kind).ownServers?.shellEnv({ workdir }));
    return Object.assign({}, ...variables) as Record<string, string>;
  }

  /** What the agent starts appears on the desktop, once there is one. A variable of the session wins. */
  #withDisplay(options: RunTurnOptions): RunTurnOptions {
    this.#options.desktop?.letAgentBrowse(options.start.agentBrowser !== false);
    this.#options.desktop?.turnStarted();
    const env = { ...this.#options.desktop?.shellEnv, ...options.env };
    const notes = [options.note, unavailableNote(options.start), this.#browserNote(options.start)];
    const note = notes.filter(Boolean).join('\n\n');
    return { ...options, env, ...(note !== '' && { note }) };
  }

  /** Once in each session of the harness, like the note about repositories. */
  #browserNote({ harnessSessionId, input, agentBrowser }: TurnStart): string | undefined {
    if (!this.#options.desktop?.offersBrowser || agentBrowser === false) return undefined;
    if (this.#toldOfBrowser && harnessSessionId !== null) return undefined;
    // A harness only takes its own commands at the start of a message. The next one is as good.
    if (input.startsWith('/')) return undefined;
    this.#toldOfBrowser = true;
    return BROWSER_NOTE;
  }

  /** `runTurn`, with an endpoint for credentials next to it when the session has any. */
  async #runWithCredentials(asked: RunTurnOptions): Promise<void> {
    const shown = this.#withDisplay(asked);
    // What the control plane sent for this turn goes before what the whole machine has.
    const secretEnv = { ...this.#environment.turnVariables, ...shown.start.secretEnv };
    const start = { ...shown.start, secretEnv };
    const options = { ...shown, start };
    if (!start.credentials) return runTurn(options);
    const { aws, awsRegion } = start.credentials;
    const endpoint = await openCredentialEndpoint({
      aws,
      ask: (kind) => this.#askForCredentials(start.turnId, kind),
    }).catch((error: unknown) => {
      options.log.error({ err: error }, 'could not open the credential endpoint');
    });
    if (!endpoint) {
      return options.emit({ type: 'turn.failed', error: 'the credentials of the session cannot be served' });
    }
    this.#options.redactor.add(start.turnId, [endpoint.token]);
    let profile: AwsProfile | undefined;
    try {
      if (aws) {
        // SDKs find the endpoint without it.
        profile = await writeAwsProfile(join(this.#awsDir, start.turnId), { region: awsRegion }).catch(
          (error: unknown) => {
            options.log.error({ err: error }, 'could not write the AWS profile');
            return undefined;
          },
        );
      }
      // What somebody bound to the session goes before the region of the role.
      const secretEnv = { ...profile?.env, ...start.secretEnv, ...endpoint.env };
      await runTurn({ ...options, start: { ...start, secretEnv } });
    } finally {
      endpoint.close();
      await profile?.remove().catch((error: unknown) => {
        options.log.warn({ err: error }, 'could not remove the AWS profile');
      });
    }
  }

  /** Values are masked in events from the moment they arrive, and kept nowhere else. */
  async #askForCredentials(turnId: string | null, kind: CredentialsKind): Promise<CredentialsAnswer> {
    if (!this.#connection.ready) return { ok: false, error: 'the control plane cannot be reached now' };
    const requestId = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    const answer = await new Promise<CredentialsAnswer>((resolve) => {
      this.#asking.set(requestId, resolve);
      timer = setTimeout(() => {
        resolve({ ok: false, error: 'the control plane did not answer in time' });
      }, CREDENTIALS_TIMEOUT_MS);
      const frame: RuntimeFrame = { type: 'credentials.request', turnId, requestId, kind };
      void this.#connection.send(JSON.stringify(frame));
    });
    clearTimeout(timer);
    this.#asking.delete(requestId);
    if (turnId !== null && this.#active?.turnId !== turnId) return { ok: false, error: 'the turn is over' };
    if (answer.ok) this.#options.redactor.add(turnId ?? 'environment', Object.values(answer.values));
    return answer;
  }

  #secretsIn(harness: HarnessKind, credential: string | null): string[] {
    if (credential === null) return [];
    return this.#options.getAdapter(harness).serverSignIns?.secrets(credential) ?? [];
  }

  /** The same for one connector that the harness connects to itself. */
  async #askForConnector(
    { turnId, harness }: TurnStart,
    { id: connectorId, version }: Parameters<RenewConnector>[0],
    refused: boolean,
  ): Promise<RenewedAccess> {
    const fail = (error: string): RenewedAccess => ({ ok: false, ended: false, error });
    if (!this.#connection.ready) return fail('the control plane cannot be reached now');
    const requestId = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    const answer = await new Promise<RenewedAccess>((resolve) => {
      this.#connectorAsking.set(requestId, resolve);
      timer = setTimeout(() => {
        resolve(fail('the control plane did not answer in time'));
      }, CONNECTOR_TIMEOUT_MS);
      const asked = { turnId, requestId, connectorId, version, refused };
      const frame: RuntimeFrame = { type: 'connector.request', ...asked };
      void this.#connection.send(JSON.stringify(frame));
    });
    clearTimeout(timer);
    this.#connectorAsking.delete(requestId);
    if (this.#active?.turnId !== turnId) return fail('the turn is over');
    if (answer.ok) this.#options.redactor.add(turnId, this.#secretsIn(harness, answer.credential));
    return answer;
  }

  /** Git's own requests, for the repository of the session. The control plane decides about each. */
  async #askForGitCredentials(ask: GitAsk): Promise<GitCredentialsAnswer> {
    const refuse = (error: string): GitCredentialsAnswer => ({ ok: false, problem: 'unreachable', error });
    if (!this.#connection.ready) return refuse('the control plane cannot be reached now');
    const requestId = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    const answer = await new Promise<GitCredentialsAnswer>((resolve) => {
      this.#gitAsking.set(requestId, resolve);
      timer = setTimeout(() => {
        resolve(refuse('the control plane did not answer in time'));
      }, GIT_CREDENTIALS_TIMEOUT_MS);
      const frame: RuntimeFrame = { type: 'git.credentials.request', requestId, ...ask };
      void this.#connection.send(JSON.stringify(frame));
    });
    clearTimeout(timer);
    this.#gitAsking.delete(requestId);
    // An agent can make git print it, so it is masked in every later event and line of the log.
    if (answer.ok) this.#options.redactor.add('git', [answer.password]);
    return answer;
  }

  #emit(turn: Turn, event: TurnEvent): void {
    // The runtime stopped before the harness did.
    if (!this.#turns.has(turn.id)) return;
    const safe = this.#options.redactor.event(event);
    turn.spool.append((seq) => {
      const frame: RuntimeFrame = { type: 'turn.event', turnId: turn.id, seq, event: safe };
      return JSON.stringify(frame);
    });
    void this.#pump();
  }

  #ack(turnId: string, throughSeq: number): void {
    const turn = this.#turns.get(turnId);
    if (!turn) return;
    turn.spool.ack(throughSeq);
    turn.sentSeq = Math.max(turn.sentSeq, turn.spool.ackedSeq);
    if (!turn.spool.full) {
      turn.onRoom?.();
      turn.onRoom = undefined;
    }
    this.#release(turn);
  }

  /** Forgets a turn once it ended and every event was acknowledged. */
  #release(turn: Turn): void {
    if (turn.finished && turn.spool.ackedSeq === turn.spool.lastSeq && this.#turns.delete(turn.id)) {
      turn.spool.close();
    }
    this.#checkDrained();
  }

  /** The only sender of turn events, so they leave in order and once per connection. */
  async #pump(): Promise<void> {
    if (this.#pumping) return;
    this.#pumping = true;
    try {
      while (this.#connection.ready) {
        const turn = [...this.#turns.values()].find((t) => t.sentSeq < t.spool.lastSeq);
        if (!turn) break;
        turn.sentSeq++;
        await this.#connection.send(turn.spool.read(turn.sentSeq));
      }
    } catch (error) {
      this.#options.log.error({ err: error }, 'could not read the spool');
    } finally {
      this.#pumping = false;
    }
  }

  /** All of it each time, so that nothing has to be known about what the control plane has. */
  #report(): void {
    const browser = this.#options.desktop?.browserState;
    const frame: RuntimeFrame = {
      type: 'machine.report',
      listening: this.#ports.listening.filter(({ port }) => port !== this.#options.desktop?.browserPort),
      directory: this.#repositories.directory,
      // The words are those of the agent, which can have read a secret.
      ...(browser && { browser: this.#options.redactor.value(browser) }),
    };
    void this.#connection.send(JSON.stringify(frame));
  }

  #sendHeartbeat(): void {
    const frame: RuntimeFrame = {
      type: 'heartbeat',
      working: this.#active !== undefined,
      activeTurnId: this.#active?.turnId ?? null,
    };
    void this.#connection.send(JSON.stringify(frame));
  }
}
