import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  type CommitAuthor,
  type ControlFrame,
  type RepositoryTask,
  type RepositoryOutcome,
  RUNTIME_PROTOCOL_VERSION,
  RuntimeFrame,
  type TurnStart,
  type TurnRepository,
} from '@yoke/contracts';
import { WebSocketServer, type WebSocket } from 'ws';

export type TurnEventFrame = Extract<RuntimeFrame, { type: 'turn.event' }>;
export type HeartbeatFrame = Extract<RuntimeFrame, { type: 'heartbeat' }>;

export type CredentialsRequestFrame = Extract<RuntimeFrame, { type: 'credentials.request' }>;

export type ConnectorRequestFrame = Extract<RuntimeFrame, { type: 'connector.request' }>;

export type GitCredentialsRequestFrame = Extract<RuntimeFrame, { type: 'git.credentials.request' }>;

export type PullRequestRequestFrame = Extract<RuntimeFrame, { type: 'pull_request.request' }>;

export type SkillRequestFrame = Extract<RuntimeFrame, { type: 'skill.request' }>;
export type PluginRequestFrame = Extract<RuntimeFrame, { type: 'plugin.request' }>;
export type ImageRequestFrame = Extract<RuntimeFrame, { type: 'image.request' }>;

export type ArtifactFrame = Extract<RuntimeFrame, { type: 'artifact.offer' | 'artifact.part' }>;

export interface FakeControlPlaneOptions {
  /** Any free one by default. */
  port?: number;
  /** Called for every turn event. Acknowledges it by default. */
  onEvent?: (frame: TurnEventFrame, plane: FakeControlPlane) => void;
  /** Called when the machine asks for credentials. No answer by default. */
  onCredentials?: (frame: CredentialsRequestFrame, plane: FakeControlPlane) => void;
  /** Called when a harness wants another access to a connector. No answer by default. */
  onConnector?: (frame: ConnectorRequestFrame, plane: FakeControlPlane) => void;
  /** Called when git on the machine wants to sign in. No answer by default. */
  onGitCredentials?: (frame: GitCredentialsRequestFrame, plane: FakeControlPlane) => void;
  /** Called when the agent asks about its pull request. No answer by default. */
  onPullRequest?: (frame: PullRequestRequestFrame, plane: FakeControlPlane) => void;
  /** Called when the machine wants a part of an image. No answer by default. */
  onImage?: (frame: ImageRequestFrame, plane: FakeControlPlane) => void;
  /** Called when the machine hands over a file, or a part of one. No answer by default. */
  onArtifact?: (frame: ArtifactFrame, plane: FakeControlPlane) => void;
  /** The same for a part of a skill. */
  onSkill?: (frame: SkillRequestFrame, plane: FakeControlPlane) => void;
  onPlugin?: (frame: PluginRequestFrame, plane: FakeControlPlane) => void;
}

const SESSION_ID = '0193f3a0-0000-7000-8000-00000000aaaa';

/** The control-plane side of the runtime protocol on a localhost port, for tests. */
export class FakeControlPlane {
  /** Frames received, each with the number of the connection (from 1) that carried it. */
  readonly received: { connection: number; frame: RuntimeFrame }[] = [];
  readonly url: string;
  readonly #server: WebSocketServer;
  readonly #onEvent: NonNullable<FakeControlPlaneOptions['onEvent']>;
  readonly #onCredentials: FakeControlPlaneOptions['onCredentials'];
  readonly #onConnector: FakeControlPlaneOptions['onConnector'];
  readonly #onGitCredentials: FakeControlPlaneOptions['onGitCredentials'];
  readonly #onPullRequest: FakeControlPlaneOptions['onPullRequest'];
  readonly #onImage: FakeControlPlaneOptions['onImage'];
  readonly #onArtifact: FakeControlPlaneOptions['onArtifact'];
  readonly #onSkill: FakeControlPlaneOptions['onSkill'];
  readonly #onPlugin: FakeControlPlaneOptions['onPlugin'];
  #socket: WebSocket | undefined;
  #connections = 0;

  private constructor(server: WebSocketServer, options: FakeControlPlaneOptions) {
    this.#server = server;
    this.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    this.#onEvent =
      options.onEvent ??
      ((frame) => {
        this.ack(frame.turnId, frame.seq);
      });
    this.#onCredentials = options.onCredentials;
    this.#onConnector = options.onConnector;
    this.#onGitCredentials = options.onGitCredentials;
    this.#onPullRequest = options.onPullRequest;
    this.#onImage = options.onImage;
    this.#onArtifact = options.onArtifact;
    this.#onSkill = options.onSkill;
    this.#onPlugin = options.onPlugin;
    server.on('connection', (socket) => {
      this.#accept(socket);
    });
  }

  static async start(options: FakeControlPlaneOptions = {}): Promise<FakeControlPlane> {
    const server = new WebSocketServer({
      host: '127.0.0.1',
      port: options.port ?? 0,
      path: '/runtime/v1/connect',
    });
    await once(server, 'listening');
    return new FakeControlPlane(server, options);
  }

  get connections(): number {
    return this.#connections;
  }
  get heartbeats(): HeartbeatFrame[] {
    return this.received.flatMap(({ frame }) => (frame.type === 'heartbeat' ? [frame] : []));
  }
  events(turnId: string, connection?: number): TurnEventFrame[] {
    return this.received.flatMap(({ connection: from, frame }) =>
      frame.type === 'turn.event' &&
      frame.turnId === turnId &&
      (connection === undefined || from === connection)
        ? [frame]
        : [],
    );
  }

  send(frame: ControlFrame): void {
    this.#socket?.send(JSON.stringify(frame));
  }
  ack(turnId: string, throughSeq: number): void {
    this.send({ type: 'turn.ack', turnId, throughSeq });
  }
  startTurn(turnId: string, input: string, options: Partial<TurnStart> = {}): void {
    this.send({
      type: 'turn.start',
      turnId,
      harness: 'fake',
      input,
      restore: null,
      harnessSessionId: null,
      toolRules: [],
      gatewayUrl: null,
      secretEnv: {},
      ...options,
    });
  }

  /** Asks something of the repository and waits for the answer. */
  async askRepository(
    action: RepositoryTask,
    author: CommitAuthor | null = null,
    /** Left out: the first. */
    repositoryId?: string,
    /** For `clone`. */
    repository?: TurnRepository,
  ): Promise<RepositoryOutcome> {
    const requestId = randomUUID();
    const which = { ...(repositoryId !== undefined && { repositoryId }), ...(repository && { repository }) };
    this.send({ type: 'repository.request', requestId, action, author, maxSeconds: 30, ...which });
    const answers = () =>
      this.received.flatMap(({ frame }) =>
        frame.type === 'repository.result' && frame.requestId === requestId ? [frame.outcome] : [],
      );
    await this.waitFor(() => answers().length > 0, `an answer to ${action.kind}`, 40_000);
    const [outcome] = answers();
    if (!outcome) throw new Error('unreachable');
    return outcome;
  }

  /** Cuts the connection without a closing handshake. The runtime may connect again. */
  drop(): void {
    this.#socket?.terminate();
    this.#socket = undefined;
  }

  /**
   * Loses the connection the way a paused machine does at some providers: it stays open on both sides,
   * but nothing gets through any more, not even a pong. What is sent after this is lost.
   */
  strand(): void {
    this.#socket?.pause();
    this.#socket = undefined;
  }

  async waitFor(condition: () => boolean, what: string, limitMs = 10_000): Promise<void> {
    const deadline = performance.now() + limitMs;
    while (!condition()) {
      if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await sleep(5);
    }
  }
  waitForConnection(connection = 1): Promise<void> {
    return this.waitFor(
      () => this.received.some((r) => r.connection >= connection && r.frame.type === 'heartbeat'),
      `connection ${String(connection)}`,
    );
  }
  /** Waits for the last event of a turn and returns all of them. */
  async turnEnd(turnId: string): Promise<TurnEventFrame[]> {
    const ended = ({ event }: TurnEventFrame) =>
      event.type === 'turn.completed' || event.type === 'turn.failed';
    await this.waitFor(() => this.events(turnId).some(ended), `the end of turn ${turnId}`);
    return this.events(turnId);
  }

  async close(): Promise<void> {
    for (const client of this.#server.clients) client.terminate();
    await new Promise((resolve) => {
      this.#server.close(resolve);
    });
  }

  #accept(socket: WebSocket): void {
    const connection = ++this.#connections;
    this.#socket = socket;
    socket.on('message', (data: Buffer) => {
      // Frames already in flight when the test dropped the connection count as lost.
      if (this.#socket !== socket) return;
      const frame = RuntimeFrame.parse(JSON.parse(data.toString()));
      this.received.push({ connection, frame });
      if (frame.type === 'hello') {
        this.send({
          type: 'welcome',
          protocol: RUNTIME_PROTOCOL_VERSION,
          sessionId: SESSION_ID,
          generation: 1,
          resumeToken: `resume-token-for-connection-${String(connection)}`,
        });
      } else if (frame.type === 'turn.event') {
        this.#onEvent(frame, this);
      } else if (frame.type === 'credentials.request') {
        this.#onCredentials?.(frame, this);
      } else if (frame.type === 'connector.request') {
        this.#onConnector?.(frame, this);
      } else if (frame.type === 'git.credentials.request') {
        this.#onGitCredentials?.(frame, this);
      } else if (frame.type === 'pull_request.request') {
        this.#onPullRequest?.(frame, this);
      } else if (frame.type === 'image.request') {
        this.#onImage?.(frame, this);
      } else if (frame.type === 'artifact.offer' || frame.type === 'artifact.part') {
        this.#onArtifact?.(frame, this);
      } else if (frame.type === 'skill.request') {
        this.#onSkill?.(frame, this);
      } else if (frame.type === 'plugin.request') {
        this.#onPlugin?.(frame, this);
      }
    });
  }
}
