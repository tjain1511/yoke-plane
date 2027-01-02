import {
  type Activity,
  type AnswerApproval,
  type Approval,
  CreateProject,
  CreateSession,
  DeleteSessions,
  type ErrorCode,
  foldEvents,
  type Me,
  type Message,
  MoveSession,
  PostMessage,
  type Project,
  type Session,
  type SessionEvent,
  type SessionEventEnvelope,
  type SessionSnapshot,
  type SessionState,
  sessionState,
  type StoredSessionEvent,
  TimelineQuery,
  type TurnChange,
  type SessionRepository,
  SessionRepositoryInput,
  SessionRepositoryQuery,
  UpdateSession,
  WakeMachine,
} from '@yoke/contracts';
import type { WorkspaceUrls } from '../api/workspace.ts';
import type { EventStream } from '../services.tsx';
import {
  ACTIVITY_SESSION_IDS,
  activitiesOf,
  activityScenes,
  outputOf,
  processesOf,
} from './demo-activities.ts';
import { createDemoAutomation } from './demo-automation.ts';
import { CONNECTOR_IDS, createDemoConnectors } from './demo-connectors.ts';
import { createDemoMachineServers, MACHINE_SIGN_INS } from './demo-machine-servers.ts';
import { createDemoPlugins } from './demo-plugins.ts';
import { createDemoSkills } from './demo-skills.ts';
import * as data from './demo-data.ts';
import { videoScenes } from './demo-video.ts';
import { createDemoGovernance } from './demo-governance.ts';
import { createDemoGit } from './demo-git.ts';
import { createDemoImages } from './demo-images.ts';
import { createDemoRepositories } from './demo-repository.ts';
import { createDemoSecrets } from './demo-secrets.ts';
import { createDemoSettings } from './demo-settings.ts';
import { accessRoute, sshKeyRoute } from './demo-terminal.ts';
import { createDemoWorkspace } from './demo-workspace.ts';

/**
 * A small stand-in for the API that lives in the browser: enough to click through every page and to
 * see every state of the chat. It keeps no data and enforces no rules worth relying on.
 */
interface Conversation {
  session: Session;
  /** The record a new stream starts from, as in the API. */
  events: SessionEventEnvelope[];
  activeTurn: SessionSnapshot['activeTurn'];
  streams: Set<DemoStream>;
  /** What the agent says once someone looks, to show a stream. */
  toSay: string | null;
  /** Counts up when a turn is stopped, so that its timers do nothing any more. */
  run: number;
  waitingForAnswer: ((decision: 'allow' | 'deny') => void) | null;
}

const WORD_MS = 90;
const CLONE_MS = 4_000;
const SNAPSHOT_EVENTS = 200;
const STREAMED =
  'The test now waits for the address:\n\n```ts\nawait waitFor(() => expect(location.pathname).toBe("/start"));\n```\n\nI am running it a hundred times. So far every run passed, and the slowest one took 340 ms';

class DemoStream extends EventTarget {
  readyState = 1;
  readonly #onClose: (stream: DemoStream) => void;
  constructor(onClose: (stream: DemoStream) => void) {
    super();
    this.#onClose = onClose;
  }
  close() {
    this.readyState = 2;
    this.#onClose(this);
  }
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const failure = (status: number, code: ErrorCode, message: string) =>
  json({ error: { code, message } }, status);
const page = (items: unknown[]) => json({ items, nextCursor: null });

export interface DemoBackend {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  openEventStream: (url: string) => EventStream;
  imageUrl: (org: string, sessionId: string, attachmentId: string) => string;
  workspaceUrls: WorkspaceUrls;
  /** Stands in for another system: comes straight back from it, and nothing is loaded anew. */
  leaveTo: (address: string) => void;
}

export function createDemoBackend(
  isSignedIn: () => boolean,
  signOut: () => void,
  video = false,
): DemoBackend {
  const now = Date.now();
  const settings = createDemoSettings(now);
  const connectors = createDemoConnectors(now);
  const machineServers = createDemoMachineServers();
  const skills = createDemoSkills(now);
  const plugins = createDemoPlugins(now);
  const automation = createDemoAutomation(now);
  const secrets = createDemoSecrets(now);
  const git = createDemoGit(now);
  const images = createDemoImages();
  const me: Me = structuredClone(data.ME);
  const governance = createDemoGovernance(now, me);
  const isAdmin = (org: string) =>
    me.organizations.some(({ slug, role }) => slug === org && role === 'admin');
  const projects: Record<string, Project[]> = { acme: data.projects(now), globex: data.projects(now) };
  const repositories = createDemoRepositories(now);
  const workspace = createDemoWorkspace(now);
  /** Processes that somebody stopped. */
  const ended = new Set<string>();
  const conversations = new Map<string, Conversation>();
  const pinned = new Set<string>([data.SESSION_IDS.expiring]);
  const unread = new Set<string>([data.SESSION_IDS.failed]);
  const unlisted = new Set<string>([data.SESSION_IDS.cleared, data.SESSION_IDS.compacted]);
  if (video) {
    for (const { session, events } of videoScenes(now)) {
      conversations.set(session.id, conversation(session, events));
    }
  } else {
    for (const session of data.sessions(now)) {
      const name = nameOf(session.id);
      if (name) {
        conversations.set(session.id, conversation(repositories.withWork(session), data.recorded(now, name)));
      }
    }
    stageScenes();
    for (const { session, events, activeTurn } of activityScenes(now)) {
      conversations.set(session.id, { ...conversation(session, events), activeTurn });
      // One of them shows what a list says of background tasks.
      if (session.id !== ACTIVITY_SESSION_IDS.command) unlisted.add(session.id);
    }
  }

  function conversation(session: Session, recorded: StoredSessionEvent[]): Conversation {
    return {
      session,
      events: recorded.map((event, index) => ({ seq: index + 1, at: session.lastActivityAt, event })),
      activeTurn: null,
      streams: new Set(),
      toSay: null,
      run: 0,
      waitingForAnswer: null,
    };
  }

  function nameOf(sessionId: string) {
    const names = Object.keys(data.SESSION_IDS) as data.DemoSessionName[];
    return names.find((name) => data.SESSION_IDS[name] === sessionId);
  }

  function stageScenes() {
    const scene = (name: data.DemoSessionName, change: Partial<Conversation>) => {
      const found = conversations.get(data.SESSION_IDS[name]);
      if (found) Object.assign(found, change);
    };
    scene('streaming', { activeTurn: { id: data.TURN_ID, status: 'running' }, toSay: STREAMED });
    scene('starting', { activeTurn: { id: data.TURN_ID, status: 'queued' } });
    scene('waking', { activeTurn: { id: data.TURN_ID, status: 'queued' } });
    scene('waiting', { activeTurn: { id: data.TURN_ID, status: 'queued' } });
    scene('approval', { activeTurn: { id: data.TURN_ID, status: 'awaiting_approval' } });
  }

  const messagesIn = (events: SessionEventEnvelope[]) =>
    events.flatMap(({ event }) =>
      event.type === 'message.created' || event.type === 'message.completed' ? event.message : [],
    );

  function pendingApprovals({ events }: Conversation): Approval[] {
    const latest = new Map<string, Approval>();
    for (const { event } of events) {
      if (event.type === 'approval.required' || event.type === 'approval.resolved') {
        latest.set(event.approval.id, event.approval);
      }
    }
    return [...latest.values()].filter(({ status }) => status === 'pending');
  }

  function stateOf(target: Conversation): SessionState {
    const last = target.events.findLast(({ event }) =>
      /^turn\.(completed|failed|interrupted)$/.test(event.type),
    );
    const turn =
      target.activeTurn ?? (last?.event.type === 'turn.failed' ? { status: 'failed' as const } : null);
    return sessionState(target.session.status, turn, pendingApprovals(target).length > 0);
  }

  function failureOf(target: Conversation): string | null {
    if (stateOf(target) !== 'failed') return null;
    const last = target.events.findLast(({ event }) => event.type === 'turn.failed')?.event;
    return last?.type === 'turn.failed' ? last.error : null;
  }

  function timeline(target: Conversation, limit: number, before = Infinity) {
    const events = foldEvents(target.events).filter(({ seq }) => seq < before);
    return { items: events.slice(-limit), hasMore: events.length > limit };
  }

  function send(target: Conversation, event: StoredSessionEvent) {
    const seq = target.events.length + 1;
    target.events.push({ seq, at: new Date().toISOString(), event });
    for (const stream of target.streams) deliver(stream, seq, event);
  }

  function deliver(stream: DemoStream, seq: number, event: SessionEvent) {
    const { type, ...rest } = event;
    stream.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(rest), lastEventId: String(seq) }));
  }

  function setMachine(target: Conversation, change: Partial<NonNullable<Session['machine']>>) {
    const current = target.session.machine;
    const next = { ...(current ?? data.machine(Date.now())), ...change };
    target.session = { ...target.session, machine: next };
    send(target, { v: 1, type: 'machine.status', machine: next });
  }

  const later = (target: Conversation, ms: number) => {
    const { run } = target;
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        if (target.run === run) resolve();
      }, ms);
    });
  };

  function newMessage(target: Conversation, role: Message['role'], body: string, turnId: string): Message {
    return {
      id: crypto.randomUUID(),
      seq: messagesIn(target.events).length + 1,
      role,
      body,
      turnId,
      createdAt: new Date().toISOString(),
    };
  }

  async function wakeMachine(target: Conversation) {
    const { machine } = target.session;
    if (machine?.status === 'running') return;
    if (machine?.status === 'paused') {
      setMachine(target, { status: 'resuming' });
      await later(target, 900);
    } else {
      const generation = machine ? machine.generation + 1 : 1;
      for (const status of ['requested', 'provisioning', 'booting'] as const) {
        setMachine(target, { status, generation, willLoseWork: false });
        await later(target, 700);
      }
    }
    setMachine(target, { status: 'running' });
  }

  async function say(target: Conversation, turnId: string, text: string) {
    for (const word of text.split(/(?<= )/)) {
      send(target, { v: 1, type: 'message.delta', turnId, text: word });
      await later(target, WORD_MS);
    }
    send(target, {
      v: 1,
      type: 'message.completed',
      turnId,
      message: newMessage(target, 'assistant', text, turnId),
    });
  }

  async function callTool(target: Conversation, turnId: string, line: string) {
    const [, connector = 'demo', tool = 'tool', argumentsText = '{}'] =
      /^\/tool (\S+) (\S+) ?(.*)$/.exec(line) ?? [];
    let input: unknown;
    try {
      input = JSON.parse(argumentsText || '{}');
    } catch {
      input = { text: argumentsText };
    }
    const callId = crypto.randomUUID();
    send(target, { v: 1, type: 'tool.requested', turnId, callId, connector, tool, arguments: input });
    const approval: Approval = {
      id: crypto.randomUUID(),
      turnId,
      source: 'gateway',
      callId,
      connector,
      tool,
      arguments: input,
      status: 'pending',
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      answeredAt: null,
    };
    const mode = target.session.permissionMode ?? 'auto';
    if (mode === 'ask') send(target, { v: 1, type: 'approval.required', turnId, approval });
    const decision =
      mode !== 'ask'
        ? mode === 'auto'
          ? 'allow'
          : 'deny'
        : await new Promise<'allow' | 'deny'>((resolve) => {
            target.waitingForAnswer = resolve;
          });
    await later(target, 500);
    send(target, {
      v: 1,
      type: 'tool.completed',
      turnId,
      callId,
      ...(decision === 'allow'
        ? { ok: true, text: `${connector}:${tool}:${JSON.stringify(input)}` }
        : { ok: false, error: mode === 'plan' ? 'not possible in plan mode' : 'declined by user' }),
    });
  }

  async function runTurn(target: Conversation, turnId: string, body: string) {
    await wakeMachine(target);
    await later(target, 300);
    target.activeTurn = { id: turnId, status: 'running' };
    const { model = null, reasoningEffort = null } = target.session;
    const permissionMode = target.session.permissionMode ?? 'auto';
    send(target, { v: 1, type: 'turn.started', turnId, model, reasoningEffort, permissionMode });
    for (const line of body.split('\n')) {
      if (line.startsWith('/fail')) {
        target.activeTurn = null;
        send(target, { v: 1, type: 'turn.failed', turnId, error: line.slice(6) || 'failed' });
        return;
      }
      if (line.startsWith('/limit')) {
        target.activeTurn = null;
        const limit = {
          window: 'five_hour',
          minutes: 300,
          resetsAt: new Date(Date.now() + 5_400_000).toISOString(),
        };
        const error = 'The 5-hour usage limit of this account is reached.\n\nusage limit reached';
        send(target, { v: 1, type: 'turn.failed', turnId, error, limit });
        return;
      }
      if (line.startsWith('/tool ')) await callTool(target, turnId, line);
      else if (line.startsWith('/slow')) await say(target, turnId, 'still working '.repeat(20).trim());
      else if (line.trim() !== '') await say(target, turnId, `Echo: ${line}`);
    }
    target.activeTurn = null;
    send(target, { v: 1, type: 'turn.completed', turnId, denied: [], cost: data.TURN_COST });
  }

  /** What runs next to the agent goes on, and the agent answers in the turn that is open for it. */
  async function join(
    target: Conversation,
    running: NonNullable<Conversation['activeTurn']>,
    turnId: string,
    body: string,
  ) {
    target.activeTurn = { ...running, waiting: false };
    await later(target, 300);
    send(target, { v: 1, type: 'agent.state', turnId: running.id, state: 'working' });
    send(target, { v: 1, type: 'turn.joined', turnId, into: running.id });
    await say(target, running.id, `Echo: ${body}`);
    target.activeTurn = { ...running, waiting: true };
    send(target, { v: 1, type: 'agent.state', turnId: running.id, state: 'waiting' });
  }

  /** Changes what the next turns use, as the API does it. */
  function choose(target: Conversation, change: TurnChange) {
    const { model = null, reasoningEffort = null, permissionMode = null } = target.session;
    const before = { model, reasoningEffort, permissionMode };
    const next = Object.assign({ ...before }, change);
    target.session = { ...target.session, ...next };
    const event = { v: 1, reason: 'user' } as const;
    if (next.model !== model || next.reasoningEffort !== reasoningEffort) {
      const chosen = { model: next.model, reasoningEffort: next.reasoningEffort };
      const previous = { model, reasoningEffort };
      send(target, { ...event, type: 'session.model_changed', ...chosen, previous });
    }
    if (next.permissionMode !== permissionMode) {
      const { permissionMode: chosen } = next;
      send(target, {
        ...{ ...event, type: 'session.mode_changed', permissionMode: chosen, previous: permissionMode },
      });
    }
  }

  function post(target: Conversation, body: string, attachmentIds: readonly string[] = []) {
    const turnId = crypto.randomUUID();
    const attachments = images.find(attachmentIds);
    const message = {
      ...newMessage(target, 'user', body, turnId),
      ...(attachments.length > 0 && { attachments }),
    };
    const names = attachments.map(({ name }) => name).join(', ');
    const asked = body === '' ? `an image called ${names}` : body;
    const running = target.activeTurn;
    if (!running) target.activeTurn = { id: turnId, status: 'queued' };
    target.session = { ...target.session, lastActivityAt: message.createdAt };
    send(target, { v: 1, type: 'message.created', message });
    if (!running) void runTurn(target, turnId, asked);
    else if (running.waiting) void join(target, running, turnId, asked);
    return { messageId: message.id, turnId };
  }

  function answer(target: Conversation, approvalId: string, { decision, answers }: AnswerApproval) {
    const pending = pendingApprovals(target).find(({ id }) => id === approvalId);
    if (!pending) return failure(409, 'approval_not_pending', 'This request was already answered.');
    const approval: Approval = {
      ...pending,
      status: decision === 'allow' ? 'allowed' : 'denied',
      answeredAt: new Date().toISOString(),
      ...(answers && { answers }),
    };
    send(target, { v: 1, type: 'approval.resolved', turnId: approval.turnId, approval });
    target.waitingForAnswer?.(decision);
    target.waitingForAnswer = null;
    return json(approval);
  }

  function createSession(input: CreateSession) {
    const refusal = automation.poolRefusal(input);
    if (refusal) return refusal;
    const [template] = data.sessions(Date.now());
    const provider = settings.providerOf(input.providerProfileId);
    if (!template) return failure(500, 'internal', 'The demo has no sessions.');
    const wanted = input.repositories ?? (input.repository ? [input.repository] : []);
    const repositories = wanted.map(git.repositoryOf);
    const session: Session = {
      ...template,
      id: crypto.randomUUID(),
      projectId: input.projectId,
      harness: input.harness,
      model: input.model ?? null,
      reasoningEffort: input.reasoningEffort ?? null,
      permissionMode: input.permissionMode ?? null,
      repository: repositories[0] ?? null,
      repositories,
      ...(provider && { provider }),
      title:
        input.title ??
        input.firstMessage?.trim().split('\n')[0]?.slice(0, 80) ??
        images.find(input.attachmentIds)[0]?.name ??
        'New chat',
      machine: null,
      createdAt: new Date().toISOString(),
    };
    const created = conversation(session, []);
    conversations.set(session.id, created);
    connectors.grant(session.id, input.connectorIds ?? []);
    skills.grant(session.id, input.skillIds);
    plugins.grant(session.id, input.pluginIds);
    secrets.choose(session.id, input.secretBindingIds ?? [], input.leftOutSecretBindingIds);
    if (input.firstMessage || input.attachmentIds) {
      post(created, input.firstMessage ?? '', input.attachmentIds);
    }
    return json(created.session, 201);
  }

  function deleteSessions(sessionIds: string[]) {
    for (const id of sessionIds) conversations.delete(id);
    return json({ deleting: sessionIds, refused: [] }, 202);
  }

  function tearDown(target: Conversation) {
    const { machine } = target.session;
    if (!machine) return;
    setMachine(target, { status: 'destroying' });
    setTimeout(() => {
      // Another one may have taken its place.
      if (target.session.machine?.generation !== machine.generation) return;
      setMachine(target, { status: 'destroyed', idleDeadlineAt: null, willLoseWork: false });
    }, 1200);
  }

  function move(target: Conversation, { providerProfileId }: MoveSession) {
    const from = target.session.provider;
    const to = settings.providerOf(providerProfileId);
    if (!from || !to) return failure(404, 'not_found', 'provider profile not found');
    if (target.activeTurn) return failure(409, 'session_busy', 'a turn is queued or running');
    tearDown(target);
    target.session = { ...target.session, provider: to };
    send(target, { v: 1, type: 'session.moved', from, to });
    send(target, { v: 1, type: 'session.updated', session: target.session });
    return json(target.session, 202);
  }

  /** Another repository, which takes a while to be there, or one less. */
  function repositoriesRoute(
    target: Conversation,
    method: string,
    { id, url, body }: { id: string | undefined; url: URL; body: unknown },
  ): Response {
    const change = (next: SessionRepository[], event: StoredSessionEvent) => {
      target.session = { ...target.session, repository: next[0] ?? null, repositories: next };
      send(target, event);
    };
    const all = () => target.session.repositories ?? [];
    if (method === 'POST') {
      const repository = git.repositoryOf(SessionRepositoryInput.parse(body));
      const at = (status: 'pending' | 'cloning' | 'ready') => ({ ...repository, status });
      change([...all(), at('pending')], { v: 1, type: 'repository.added', repository: at('pending') });
      if (target.session.machine?.status !== 'running') return json(at('pending'), 201);
      const say = (status: 'cloning' | 'ready') => {
        if (!all().some((one) => one.id === repository.id)) return;
        change(
          all().map((one) => (one.id === repository.id ? at(status) : one)),
          {
            ...{ v: 1, type: 'repository.status', turnId: null, repository: at(status), replaced: false },
            ...(status === 'ready' ? { change: 'cloned', seconds: 4 } : { change: 'cloning' }),
          },
        );
      };
      say('cloning');
      setTimeout(() => {
        say('ready');
      }, CLONE_MS);
      return json(at('pending'), 201);
    }
    const repository = all().find((one) => one.id === id);
    if (!repository) return failure(404, 'not_found', 'There is no such repository.');
    const deleteFiles = url.searchParams.get('files') === 'delete';
    const rest = all().filter((one) => one !== repository);
    change(rest, { v: 1, type: 'repository.removed', repository, deleteFiles });
    return json({ operation: null });
  }

  function sessionRoute(
    target: Conversation,
    method: string,
    rest: string[],
    url: URL,
    body: unknown,
  ): Response {
    const [resource, itemId] = rest;
    if (resource === undefined && method === 'PATCH') {
      const { title, status, ...change } = UpdateSession.parse(body);
      choose(target, change);
      target.session = { ...target.session, ...(title && { title }), ...(status && { status }) };
      send(target, { v: 1, type: 'session.updated', session: target.session });
    }
    if (resource === undefined) return json(target.session);
    if (resource === 'pin') {
      if (method === 'PUT') pinned.add(target.session.id);
      else pinned.delete(target.session.id);
      return json(null);
    }
    if (resource === 'seen') {
      unread.delete(target.session.id);
      return json(null);
    }
    if (resource === 'timeline') {
      const { before, limit } = TimelineQuery.parse(Object.fromEntries(url.searchParams));
      const { items, hasMore } = timeline(target, limit, before);
      return json({ items, nextCursor: hasMore ? String(items[0]?.seq) : null });
    }
    if (resource === 'usage') return json(data.sessionUsage(target.session.harness));
    if (resource === 'connectors') {
      const { id } = target.session;
      return connectors.sessionRoute(id, method, body, plugins.of(id));
    }
    if (resource === 'skills') return skills.sessionRoute(target.session.id, method, body);
    if (resource === 'plugins') return plugins.sessionRoute(target.session.id, method, body);
    if (resource === 'access' || resource === 'pages' || resource === 'ssh') {
      return accessRoute(target.session, method, { resource, ...(itemId && { id: itemId }), body });
    }
    if (resource === 'repositories') return repositoriesRoute(target, method, { id: itemId, url, body });
    if (resource === 'repository') {
      const { repositoryId } = SessionRepositoryQuery.parse(Object.fromEntries(url.searchParams));
      const asked = { method, repositoryId, path: rest.slice(1), body };
      const found = repositories.route(target.session, asked, {
        send: (event) => {
          send(target, event);
        },
        setRepositories: (all) => {
          target.session = { ...target.session, repository: all[0] ?? null, repositories: all };
        },
      });
      return found === undefined ? failure(404, 'not_found', 'There is no repository.') : json(found);
    }
    if (resource === 'machine-sign-ins') {
      if (method === 'GET') return json({ items: MACHINE_SIGN_INS });
      return json({ connectorId: CONNECTOR_IDS.sketches, created: true });
    }
    if (resource === 'machine-servers' || resource === 'repository-servers') {
      return machineServers(target.session, method, resource, body);
    }
    if (resource === 'processes') {
      if (method !== 'GET') {
        ended.add(itemId ?? '');
        return new Response(null, { status: 204 });
      }
      const left = processesOf(target.session.id, activitiesOf(target.events), now);
      return json({ items: left.filter((process) => !ended.has(process.id)), nextCursor: null });
    }
    if (rest[4] === 'output') return json(outputOf(target.events, rest[3] ?? ''));
    if (resource === 'workspace' || resource === 'outputs' || resource === 'artifacts') {
      return workspace.route(target.session, method, rest, body);
    }
    if (resource === 'networks') return secrets.networksRoute(target.session);
    if (resource === 'secret-bindings') return secrets.sessionRoute(target.session, method, body);
    if (resource === 'messages') {
      const message = PostMessage.parse(body);
      return json(post(target, message.body, message.attachmentIds), 202);
    }
    if (resource === 'approvals' && itemId) {
      return answer(target, itemId, body as AnswerApproval);
    }
    const activities = rest[2] === 'activities' ? activitiesOf(target.events) : [];
    const activity = activities.find(({ id }) => id === rest[3]);
    if (activity && rest[4] === 'messages') {
      const { body: text } = body as { body: string };
      const { id: activityId, turnId } = activity;
      send(target, { ...{ v: 1, type: 'activity.message', turnId, activityId, text }, from: 'person' });
      return json({}, 202);
    }
    const stopping =
      rest[3] === 'stop' ? activities.filter(({ status }) => status === 'running') : [activity];
    for (const activity of stopping) {
      if (!activity) continue;
      const { turnId } = activity;
      const tell = (activity: Activity) => {
        send(target, { v: 1, type: 'activity.updated', turnId, activity });
      };
      tell({ ...activity, stopping: true });
      void later(target, 600).then(() => {
        const endedAt = new Date().toISOString();
        tell({ ...activity, status: 'cancelled', ending: 'stopped_by_user', endedAt });
      });
    }
    if (activities.length > 0) return json({}, 202);
    if (resource === 'turns' && target.activeTurn) {
      const turnId = target.activeTurn.id;
      const runs = activitiesOf(target.events).some(({ status }) => status === 'running');
      if ((body as { keepBackground?: boolean } | null)?.keepBackground && runs) {
        target.run += 1;
        target.activeTurn = { id: turnId, status: 'running', waiting: true };
        send(target, { v: 1, type: 'agent.state', turnId, state: 'waiting', stopped: true });
        return json({}, 202);
      }
      target.run += 1;
      target.activeTurn = null;
      send(target, { v: 1, type: 'turn.interrupted', turnId, reason: 'user' });
      return json({}, 202);
    }
    if (resource === 'end') {
      target.run += 1;
      target.session = { ...target.session, status: 'archived' };
      send(target, { v: 1, type: 'session.updated', session: target.session });
      tearDown(target);
      return json(target.session, 202);
    }
    if (resource === 'machine' && itemId === 'wake') {
      const { startNew } = WakeMachine.parse(body);
      const { machine } = target.session;
      const isGone = !machine || ['destroying', 'destroyed', 'failed'].includes(machine.status);
      if (isGone && !startNew) return failure(409, 'machine_gone', 'the session has no machine to wake');
      void later(target, 300).then(() => wakeMachine(target));
      return json(target.session, 202);
    }
    if (resource === 'machine' && itemId === 'pause') {
      setMachine(target, { status: 'pausing', idleDeadlineAt: null });
      void later(target, 900).then(() => {
        setMachine(target, { status: 'paused' });
      });
      return json(target.session, 202);
    }
    if (resource === 'clear') {
      if (target.activeTurn) return failure(409, 'session_busy', 'a turn is queued or running');
      const said = messagesIn(target.events).length;
      const last = target.events.findLast(({ event }) => event.type === 'session.cleared')?.event;
      if (said === (last?.type === 'session.cleared' ? last.throughSeq : 0)) return json({ cleared: false });
      send(target, { v: 1, type: 'session.cleared', throughSeq: said });
      return json({ cleared: true });
    }
    if (resource === 'move') return move(target, MoveSession.parse(body));
    return failure(404, 'not_found', 'There is no such page.');
  }

  function listSessions(org: string, query: URLSearchParams) {
    const words = query.get('search')?.toLowerCase() ?? '';
    const wanted = query.get('pinned');
    const items = [...conversations.values()]
      .filter(({ session }) => !unlisted.has(session.id))
      .map((target) => ({
        ...data.listed(target.session),
        pinned: pinned.has(target.session.id),
        unread: unread.has(target.session.id),
        awaitingApproval: pendingApprovals(target).length > 0,
        state: stateOf(target),
        turnFailure: failureOf(target),
      }))
      .filter(
        (session) =>
          org === 'acme' &&
          (!query.has('status') || session.status === query.get('status')) &&
          (query.get('owner') === 'all' || session.ownerUserId === data.USER_ID) &&
          session.title.toLowerCase().includes(words) &&
          (wanted === null || session.pinned === (wanted === 'only')),
      )
      .toSorted((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
    return page(items.slice(0, Number(query.get('limit') ?? 25)));
  }

  function route(method: string, url: URL, body: unknown): Response {
    if (url.pathname === '/auth/logout') {
      signOut();
      return json({});
    }
    if (!isSignedIn()) return failure(401, 'unauthenticated', 'Sign in first.');
    const [area, org = '', resource, itemId, ...rest] = url.pathname.replace('/api/v1/', '').split('/');
    if (area === 'me' && org === 'tokens') return automation.personalRoute(method, resource, body);
    if (area === 'me' && org === 'ssh-keys') return sshKeyRoute(method, resource, body);
    if (area === 'me') {
      if (method === 'POST') {
        me.activeOrganizationSlug = (body as { organizationSlug: string }).organizationSlug;
      }
      return json(me);
    }
    const governed = governance.route(method, url, body);
    if (governed) return governed;
    if (resource === 'projects') {
      const list = (projects[org] ??= []);
      if (method === 'GET') return page(list);
      const project = {
        ...CreateProject.parse(body),
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
      };
      list.push(project);
      return json(project, 201);
    }
    const path = [resource ?? '', ...(itemId ? [itemId] : []), ...rest];
    const answer =
      settings.route(method, path, body, url.searchParams.get('owner') === 'all' ? 'all' : 'me') ??
      connectors.route(method, path, body) ??
      skills.route(method, path, body) ??
      plugins.route(method, path, body) ??
      automation.route(method, path, body) ??
      secrets.route(method, path, url, body, { admin: isAdmin(org) }) ??
      git.route(method, path, url, body);
    if (answer) return answer;
    if (resource === 'audit') return page(data.audit(now));
    // The machines of the demo are gone at once, except for a picture of the wait.
    if (resource === 'session-deletions') {
      const wait = sessionStorage.getItem('yoke-demo-deleting');
      return json({ deleting: wait === null ? 0 : 2, delayed: wait === 'delayed' ? 1 : 0 });
    }
    if (resource === 'sessions' && itemId === 'delete' && method === 'POST') {
      return deleteSessions(DeleteSessions.parse(body).sessionIds);
    }
    if (resource === 'sessions' && itemId !== undefined && rest.length === 0 && method === 'DELETE') {
      return deleteSessions([itemId]);
    }
    if (resource === 'sessions' && itemId === undefined) {
      return method === 'GET'
        ? listSessions(org, url.searchParams)
        : createSession(CreateSession.parse(body));
    }
    const target = conversations.get(itemId ?? '');
    return target
      ? sessionRoute(target, method, rest, url, body)
      : failure(404, 'not_found', 'There is no such session.');
  }

  return {
    fetch: async (url, init) => {
      await new Promise((resolve) => {
        setTimeout(resolve, 80);
      });
      const address = new URL(url, location.origin);
      // For a picture of the wait.
      if (address.pathname.endsWith('/limits/refresh') && sessionStorage.getItem('yoke-demo-silent-vendor')) {
        await new Promise(() => undefined);
      }
      if (address.pathname.includes('/attachments')) return images.route(init, address);
      const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      return route(init.method ?? 'GET', address, body);
    },
    workspaceUrls: workspace.urls,
    imageUrl: (_org, _sessionId, attachmentId) => images.urlOf(attachmentId),
    leaveTo: (address) => {
      if (!git.finishConnect(address)) connectors.finishSignIn(address);
    },
    openEventStream: (url) => {
      const sessionId = /sessions\/([^/]+)\/events$/.exec(url)?.[1] ?? '';
      const target = conversations.get(sessionId);
      const stream = new DemoStream((closed) => target?.streams.delete(closed));
      setTimeout(() => {
        if (!target || stream.readyState === 2) return;
        target.streams.add(stream);
        stream.dispatchEvent(new Event('open'));
        const { items, hasMore } = timeline(target, SNAPSHOT_EVENTS);
        deliver(stream, target.events.length, {
          v: 1,
          type: 'snapshot',
          session: target.session,
          timeline: items,
          hasMore,
          messages: messagesIn(items),
          pendingApprovals: pendingApprovals(target),
          activities: activitiesOf(target.events),
          activeTurn: target.activeTurn,
        });
        askInBrowser(target);
        void sayWhatIsLeft(target);
      }, 60);
      return stream;
    },
  };

  /** With `?desktop=asked` in the address of the page. */
  function askInBrowser(target: Conversation) {
    if (new URLSearchParams(location.search).get('desktop') !== 'asked') return;
    const at = new Date().toISOString();
    const text = 'Please sign in to the bike shop, and then press Done.';
    const asked = { id: crypto.randomUUID(), text, at };
    send(target, {
      ...{ v: 1, type: 'browser.changed', news: 'asked' },
      browser: { held: false, asked, opened: null },
    });
  }

  /** The turn stays unfinished, so the end of the text shows how streaming looks. */
  async function sayWhatIsLeft(target: Conversation) {
    const words = target.toSay?.split(/(?<= )/) ?? [];
    target.toSay = null;
    for (const text of words) {
      await later(target, WORD_MS / 3);
      send(target, { v: 1, type: 'message.delta', turnId: data.TURN_ID, text });
    }
  }
}
