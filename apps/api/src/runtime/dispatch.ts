import type { ControlFrame, Message, ToolRule } from '@yoke/contracts';
import {
  type Db,
  getClearedThrough,
  getJoinedChoice,
  getMachine,
  getSession,
  getTurn,
  getTurnInput,
  listDueActivityMessages,
  listDueActivityStops,
  listDueApprovalAnswers,
  listDueInterrupts,
  listDuePauses,
  listMessages,
  listSessionConnectors,
  listSessionUnavailable,
  listToolNames,
  listTurnGenerations,
  setTurnAccount,
  listUnfinishedTurns,
  lockSession,
  type Machine,
  markActivityMessageDelivered,
  markActivityStopDelivered,
  markApprovalDelivered,
  markInterruptDelivered,
  markJoinDelivered,
  markPauseDelivered,
  mintGatewayToken,
  type RuntimeBinding,
  type Trx,
  type Turn,
  withTenant,
} from '@yoke/db';
import {
  type Availability,
  buildRestoreContext,
  type Clock,
  canRunTurns,
  isLiveMachine,
  isTurnActive,
  type ResolvedSettings,
  splitForRestore,
} from '@yoke/domain';
import type { SecretStore } from '@yoke/secrets';
import { connectorsForTurn, gitAccountsForTurn, recordAvailability, together } from '../availability.ts';
import type { ApiConfig } from '../config.ts';
import { refuseForCost } from '../cost-budgets.ts';
import { loginForTurn } from '../harness-accounts.ts';
import type { GitHostConfig } from '../git-hosts.ts';
import { turnRepositories } from '../git-repositories.ts';
import {
  type HarnessAccessPlan,
  type HarnessAccessRead,
  harnessConnectorsForTurn,
  harnessToolRules,
  readHarnessAccess,
} from '../harness-connectors.ts';
import { serversForTurn } from '../machine-servers.ts';
import { pluginsForTurn } from '../plugins.ts';
import { skillsForTurn } from '../skills.ts';
import { loadSettings, type SettingsConfig, withLoginSettings } from '../settings.ts';
import { networksForTurn } from '../private-networks.ts';
import {
  githubVariables,
  type GithubTokenPlan,
  type GithubTokenRead,
  planGithubToken,
  readGithubToken,
} from '../github-token.ts';
import type { GitAccounts } from '../git-accounts.ts';
import { planSecrets, readSecrets, type SecretsPlan, type SecretsRead } from '../session-secrets.ts';
import type { SourceReader } from '../source-reader.ts';
import { choiceForAgent, GATEWAY_TOOL_RULE, modeOf } from '../turn-choice.ts';
import { failTurn, moveTurn } from '../turns.ts';
import { lateMessages, textOf } from './late-messages.ts';
import { markRuntimeConnected } from './machine-status.ts';

type TurnStart = Extract<ControlFrame, { type: 'turn.start' }>;
type TurnInterrupt = Extract<ControlFrame, { type: 'turn.interrupt' }>;

export interface DispatchContext {
  db: Db;
  config: SettingsConfig &
    GitHostConfig &
    Pick<
      ApiConfig,
      | 'YOKE_DEV_TOOL_RULES'
      | 'YOKE_DEV_TURN_ENV'
      | 'YOKE_GATEWAY_URL'
      | 'YOKE_SIGN_IN_TOKEN'
      | 'YOKE_SIGN_IN_URL'
    >;
  secrets: SecretStore;
  sources: SourceReader;
  git: GitAccounts;
  clock: Clock;
  binding: RuntimeBinding;
  /** The runtime at the other end can fetch the images of a message. */
  takesImages: boolean;
  /** It reports activities, and can stop one. */
  hasActivities: boolean;
  /** It takes messages for a turn that runs, and can stop the main agent alone. */
  takesMessages: boolean;
  /** It reports its repositories, and hands over artifacts. */
  hasWorkspace: boolean;
  /** It can fetch skills and give them to its harnesses. */
  takesSkills: boolean;
  /** The same for plugins. */
  takesPlugins: boolean;
  /** Its harnesses can connect to connectors themselves. */
  takesConnectors: boolean;
  now: () => Date;
  /** Resolves to false when the frame did not leave this process. */
  send: (frame: ControlFrame) => Promise<boolean>;
}

export interface DispatchCause {
  /** Also repeat what an earlier connection may have lost. The runtime ignores what it knows. */
  reconnected: boolean;
  /**
   * Somebody says the machine is awake. A mere poll must not end `resuming`: the worker may not have
   * woken the machine yet, and would then never do it.
   */
  awake: boolean;
}

/** How often a turn is built again because its bindings changed or one before it failed. */
const MAX_ATTEMPTS = 10;

/** What was read for a turn with no transaction open. */
interface Read {
  secrets?: SecretsRead;
  access?: HarnessAccessRead;
  /** The token of the owner's GitHub connection. */
  github?: { key: string; token: GithubTokenRead };
}
/** What has to be read first. */
type ToRead = { plan: SecretsPlan } | { access: HarnessAccessPlan } | { github: GithubTokenPlan };
const isToRead = (result: unknown): result is ToRead =>
  typeof result === 'object' &&
  result !== null &&
  ('plan' in result || 'access' in result || 'github' in result);

/**
 * Runs `work` in a transaction. When it needs values from secret sources or renewed sign-ins it returns what
 * to read; that is read with no transaction open, and `work` runs again with it.
 */
async function withSecrets<T>(
  context: DispatchContext,
  work: (trx: Trx, read: Read) => Promise<T | ToRead>,
): Promise<T> {
  const { binding } = context;
  let read: Read = {};
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const result = await withTenant(context.db, binding, (trx) => work(trx, read));
    if (!isToRead(result)) return result;
    if ('plan' in result) read = { ...read, secrets: await readSecrets(context, binding, result.plan) };
    else if ('github' in result) {
      const { account, key } = result.github;
      if (!account) throw new Error('there is no account to read a token of');
      const token = await readGithubToken(context.git, binding, account, binding.sessionId);
      read = { ...read, github: { key, token } };
    } else {
      const more = await readHarnessAccess(context, binding, result.access, { sessionId: binding.sessionId });
      read = { ...read, access: new Map([...(read.access ?? []), ...more]) };
    }
  }
  throw new Error('the secret bindings of the session did not stay the same for long enough');
}

/**
 * Sends a runtime everything that is due, in order: answers to its approvals, interrupts, stops of single
 * activities, messages for the turn that runs, and the next turn when none is active. Returns `gone` when the machine is being removed.
 */
export async function sendDue(
  context: DispatchContext,
  { reconnected, awake }: DispatchCause,
): Promise<'ok' | 'gone'> {
  const { db, binding, now, send } = context;
  const query = { sessionId: binding.sessionId, generation: binding.generation, redeliver: reconnected };
  const inTenant = <T>(work: (trx: Trx) => Promise<T>) => withTenant(db, binding, work);

  // First, because the answers and interrupts below may be about this turn.
  if (reconnected) {
    const repeated = await withSecrets(context, (trx, read) => undeliveredTurn(trx, context, read));
    if (repeated) await send(repeated);
  }

  const answers = await inTenant((trx) => listDueApprovalAnswers(trx, binding, query));
  for (const { approval, harnessApprovalId, rememberConnectorId } of answers) {
    if (harnessApprovalId === null) continue;
    // The answer may count for more than this call.
    const toolRules =
      context.takesConnectors && rememberConnectorId !== null
        ? await inTenant((trx) => rulesNow(trx, binding, approval.turnId))
        : undefined;
    const sent = await send({
      type: 'approval.resolve',
      turnId: approval.turnId,
      approvalId: harnessApprovalId,
      decision: approval.status === 'allowed' ? 'allow' : 'deny',
      ...(approval.answers && { answers: approval.answers }),
      ...(toolRules && { toolRules }),
    });
    if (!sent) return 'ok';
    // Marked after sending: a crash in between sends it twice, never not at all.
    await inTenant((trx) => markApprovalDelivered(trx, binding, { approvalId: approval.id, now: now() }));
  }

  for (const turnId of await inTenant((trx) => listDueInterrupts(trx, binding, query))) {
    if (!(await send({ type: 'turn.interrupt', turnId }))) return 'ok';
    await inTenant((trx) => markInterruptDelivered(trx, binding, { turnId, now: now() }));
  }

  // An older runtime knows only the whole turn.
  const keepBackground = context.takesMessages && { keepBackground: true };
  for (const turnId of await inTenant((trx) => listDuePauses(trx, binding, query))) {
    if (!(await send({ type: 'turn.interrupt', turnId, ...keepBackground }))) return 'ok';
    await inTenant((trx) => markPauseDelivered(trx, binding, { turnId, now: now() }));
  }

  if (context.hasActivities) {
    for (const { turnId, id } of await inTenant((trx) => listDueActivityStops(trx, binding, query))) {
      if (!(await send({ type: 'activity.stop', turnId, activityId: id }))) return 'ok';
      await inTenant((trx) => markActivityStopDelivered(trx, binding, { turnId, id, now: now() }));
    }
  }
  if (context.takesMessages) {
    const { config } = context;
    const late = await inTenant((trx) =>
      lateMessages(trx, binding, { config, redeliver: reconnected, now: now() }),
    );
    for (const { waitingTurnId, frame } of late) {
      // Marked before sending, because only then may the machine ask for its images. If it is lost, the
      // next connection repeats it.
      await inTenant((trx) => markJoinDelivered(trx, binding, { turnId: waitingTurnId, now: now() }));
      if (!(await send(frame))) return 'ok';
    }
    for (const message of await inTenant((trx) => listDueActivityMessages(trx, binding, query))) {
      const { id, turnId, activityId, body: text } = message;
      if (!(await send({ type: 'activity.message', turnId, activityId, messageId: id, text }))) return 'ok';
      await inTenant((trx) => markActivityMessageDelivered(trx, binding, { id, now: now() }));
    }
  }

  const next = await withSecrets(context, async (trx, read) => {
    if (!(await lockSession(trx, binding, binding.sessionId))) return 'gone';
    if (awake) await markRuntimeConnected(trx, binding, now());
    const machine = await getMachine(trx, binding, binding.machineId);
    if (!machine || !isLiveMachine(machine.status) || machine.status === 'destroying') return 'gone';
    return canRunTurns(machine.status) ? takeNextTurn(trx, context, machine, read) : undefined;
  });
  if (next === 'gone') return 'gone';
  // If this is lost, the turn stays `dispatched` and the next connection repeats it.
  if (next) await send(next);
  return 'ok';
}

/**
 * Marks the oldest queued turn as dispatched, unless one is active. A turn whose harness cannot be
 * signed in fails here, and the next one gets its chance.
 */
async function takeNextTurn(
  trx: Trx,
  context: DispatchContext,
  machine: Machine,
  read: Read,
): Promise<TurnStart | ToRead | undefined> {
  const { binding, now } = context;
  const turns = await listUnfinishedTurns(trx, binding, binding.sessionId);
  if (turns.some(({ status }) => isTurnActive(status))) return undefined;
  for (const [index, turn] of turns.entries()) {
    const start = await buildTurnStart(trx, context, machine, turn, turns.slice(index), read);
    if (isToRead(start)) return start;
    if ('wait' in start) return undefined;
    if (start.ok) {
      await moveTurn(trx, binding, turn, 'dispatched', now(), { generation: binding.generation });
      const { sessionId } = binding;
      const about = { sessionId, turnId: turn.id, found: start.found, now: now() };
      const { regained } = await recordAvailability(trx, binding, about);
      const availableAgain = regained.map(({ name }) => name);
      return { ...start.frame, ...(availableAgain.length > 0 && { availableAgain }) };
    }
    await failTurn(trx, binding, turn, start.error, now());
  }
  return undefined;
}

/** The turn sent to this machine of which nothing has come back yet. */
async function undeliveredTurn(
  trx: Trx,
  context: DispatchContext,
  read: Read,
): Promise<TurnStart | TurnInterrupt | ToRead | undefined> {
  const { binding, now } = context;
  if (!(await lockSession(trx, binding, binding.sessionId))) return undefined;
  const turns = await listUnfinishedTurns(trx, binding, binding.sessionId);
  const turn = turns.find((t) => t.status === 'dispatched' && t.generation === binding.generation);
  if (!turn) return undefined;
  const machine = await getMachine(trx, binding, binding.machineId);
  if (!machine) return undefined;
  const start = await buildTurnStart(trx, context, machine, turn, turns, read);
  if (isToRead(start)) return start;
  if ('wait' in start) return undefined;
  if (start.ok) return start.frame;
  await failTurn(trx, binding, turn, start.error, now());
  // It may have arrived the first time.
  return { type: 'turn.interrupt', turnId: turn.id };
}

/** `ToRead`: first read that, then build it again. */
type BuiltTurn =
  | { ok: true; frame: TurnStart; found: Required<Availability> }
  | { ok: false; error: string }
  | ToRead
  /** Something is still on its way. Whoever finishes it says so. */
  | { wait: true };

async function buildTurnStart(
  trx: Trx,
  context: DispatchContext,
  machine: Machine,
  turn: Turn,
  unfinished: readonly Turn[],
  { secrets: secretsRead, access, github: githubRead }: Read,
): Promise<BuiltTurn> {
  const { binding, config, secrets, now } = context;
  const { sessionId } = binding;
  const session = await getSession(trx, binding, sessionId);
  const input = await getTurnInput(trx, binding, turn.id);
  if (!session || !input) throw new Error(`turn ${turn.id} has no session or no message`);
  const { attachments: images } = input;
  // An older runtime would run the turn as if there were none.
  if (images && !context.takesImages) {
    return { ok: false, error: 'the machine of this session is too old to take images' };
  }
  // Read now: what is turned off counts from the next turn.
  const whose = { projectId: session.projectId, userId: session.ownerUserId };
  const settings = await loadSettings(trx, binding, config, whose);
  // One that was sent already began with its networks.
  let joined = together();
  if (turn.status === 'queued') {
    const at = { machineId: machine.id, settings, now: now() };
    const networks = await networksForTurn(trx, binding, session, at);
    if (!('ok' in networks) || !networks.ok) return networks;
    joined = networks.found;
  }
  const holder = { turnId: turn.id };
  const wanted = { session, holder, purpose: 'turn', settings, read: secretsRead } as const;
  const plan = await planSecrets(trx, binding, context, wanted);
  if (plan && plan.key !== secretsRead?.key) return { plan };
  const bound = plan ? secretsRead : undefined;
  if (bound && !bound.ok) return bound;
  // For the machine too, unless it is old or the settings keep everything to turns: then only here.
  const about = { session, settings, effective: plan?.effective ?? null, now: now() };
  const github = await planGithubToken(trx, binding, about);
  const isGiven = github.state === 'given';
  // Renewing the token changes the key, so one that was read for this turn is enough.
  if (isGiven && !githubRead) return { github };
  const token = isGiven && githubRead?.token.ok ? githubVariables(githubRead.token.token) : {};

  const allowed = withLoginSettings(config, settings);
  const login = await loginForTurn(trx, binding, { config: allowed, secrets }, session, turn.id);
  if (!login.ok) return login;
  // One that was sent already goes on, like every turn that runs.
  if (turn.status === 'queued') {
    const { projectId, ownerUserId } = session;
    const payer = { projectId, ownerUserId, accountId: login.account?.id, now: now() };
    const error = await refuseForCost(trx, binding, settings, { ...payer, turnId: turn.id, sessionId });
    if (error !== null) return { ok: false, error };
  }
  const connected = await harnessConnectorsForTurn(trx, binding, {
    ...{ session, settings, takes: context.takesConnectors, read: access },
  });
  if ('access' in connected) return connected;
  await setTurnAccount(trx, binding, { turnId: turn.id, account: login.account });

  // Only the first turn on a machine that replaces one the agent already worked on needs history.
  const generations = await listTurnGenerations(trx, binding, { sessionId, exceptTurnId: turn.id });
  const replacesMachine = generations.length > 0 && !generations.includes(binding.generation);
  // Messages still waiting for their own turn, this one included, are not history yet.
  const waiting = new Set(unfinished.map(({ id }) => id));
  // What was said before a person cleared the conversation is not to be remembered.
  const history = replacesMachine
    ? (
        await listMessages(trx, binding, {
          sessionId,
          afterSeq: await getClearedThrough(trx, binding, sessionId),
        })
      ).filter((m) => !m.turnId || !waiting.has(m.turnId))
    : [];

  const keeps = context.hasWorkspace && settings['workspace.artifactsEnabled'].value;
  const gatewayUrl = await gatewayFor(trx, binding, config, machine, { turnId: turn.id, keeps });
  const repositories = await turnRepositories(trx, binding, config, settings, session, now());
  const packed = context.takesSkills
    ? await skillsForTurn(trx, binding, settings, { sessionId, turnId: turn.id })
    : undefined;
  const plugged = context.takesPlugins
    ? await pluginsForTurn(trx, binding, settings, { sessionId, turnId: turn.id })
    : undefined;
  const servers = await serversForTurn(trx, binding, settings, session);
  const choice = choiceForAgent(config, session, turn);
  const found = together(
    joined,
    ...(bound ? [bound] : []),
    await connectorsForTurn(trx, binding, session),
    connected.found,
    await gitAccountsForTurn(trx, binding, sessionId, now()),
    ...(packed ? [packed.found] : []),
    ...(plugged ? [plugged.found] : []),
  );
  const frame: TurnStart = {
    type: 'turn.start',
    turnId: turn.id,
    harness: session.harness,
    input: await textOf(trx, binding, sessionId, input),
    restore: history.length > 0 ? await restoreFrom(trx, binding, settings, history) : null,
    harnessSessionId: machine.harnessSessionRef,
    ...choice,
    toolRules: [
      ...choice.toolRules,
      ...(gatewayUrl === null ? [] : [GATEWAY_TOOL_RULE]),
      ...(await harnessToolRules(trx, binding, session, choice.permissionMode)),
    ],
    gatewayUrl,
    // Bindings cannot name what signs a harness in; if one ever did, the login would still win.
    secretEnv: { ...token, ...bound?.environment, ...login.secretEnv },
    ...(bound && {
      credentials: {
        aws: bound.aws !== null,
        ...(bound.awsRegion !== null && { awsRegion: bound.awsRegion }),
      },
    }),
    ...repositories,
    ...(images && { images }),
    ...(context.hasWorkspace && {
      workspace: { maxArtifactBytes: keeps ? settings['workspace.maxArtifactBytes'].value : null },
    }),
    ...(packed && { skills: packed.skills }),
    ...(plugged && { plugins: plugged.plugins }),
    ...(servers && { servers }),
    ...(connected.connectors.length > 0 && { connectors: connected.connectors }),
    unavailable: turn.status === 'queued' ? found.missing : await knownMissing(trx, binding),
    ...(found.unknown.some(({ kind }) => kind === 'skill' || kind === 'plugin') && { reportPackages: true }),
    agentBrowser: settings['access.agentBrowser'].value,
    ...(turn.requestId !== null && { requestId: turn.requestId }),
  };
  return { ok: true, frame, found };
}

/** For what the agent of a turn uses since the last message that it took. */
async function rulesNow(trx: Trx, binding: RuntimeBinding, turnId: string): Promise<ToolRule[]> {
  const session = await getSession(trx, binding, binding.sessionId);
  const choice = (await getJoinedChoice(trx, binding, turnId)) ?? (await getTurn(trx, binding, turnId));
  return session && choice ? harnessToolRules(trx, binding, session, modeOf(choice)) : [];
}

/** As it was said when the turn was sent the first time. The machine finds out about its packages itself. */
const knownMissing = async (trx: Trx, binding: RuntimeBinding) =>
  (await listSessionUnavailable(trx, binding, binding.sessionId)).filter(
    ({ kind, code }) => code !== 'unavailable' || (kind !== 'skill' && kind !== 'plugin'),
  );

/** What the agent gets of a conversation that it cannot remember (ADR 0007, ADR 0019). */
async function restoreFrom(
  trx: Trx,
  tenant: RuntimeBinding,
  settings: ResolvedSettings,
  history: readonly Message[],
): Promise<TurnStart['restore']> {
  const split = splitForRestore(history, {
    budgetChars: settings['restore.budgetChars'].value,
    summaryChars: settings['restore.summaryChars'].value,
  });
  const turnIds = split.summaryChars > 0 ? split.omitted.flatMap(({ turnId }) => turnId ?? []) : [];
  return buildRestoreContext(split, await listToolNames(trx, tenant, turnIds));
}

/**
 * The address of the session's tools for one turn, or null when it has none: no connector, and no artifacts
 * to keep (`keeps`). The token is part
 * of the address, because that is all that every harness can be configured with. A turn that is sent
 * again gets a second token, and the first one keeps working.
 */
async function gatewayFor(
  trx: Trx,
  { organizationId, sessionId, generation, machineId }: RuntimeBinding,
  config: DispatchContext['config'],
  machine: Machine,
  { turnId, keeps }: { turnId: string; keeps: boolean },
): Promise<string | null> {
  const connectors = await listSessionConnectors(trx, { organizationId }, sessionId);
  if (!keeps && connectors.every(({ harnesses }) => harnesses !== null)) return null;
  const token = await mintGatewayToken(
    trx,
    { organizationId, sessionId, generation, machineId, turnId },
    { expiresAt: machine.lifetimeDeadlineAt },
  );
  const url = new URL(config.YOKE_GATEWAY_URL);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/mcp/v1/sessions/${sessionId}`;
  url.searchParams.set('token', token);
  return url.href;
}
