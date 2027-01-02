import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  compactCommand,
  type Compaction,
  type HarnessEvent,
  type LimitWindow,
  type ModelUsage,
  type PlanLimits,
} from '@yoke/contracts';
import type { HarnessAdapter, HarnessPlace, TurnContext, TurnInput } from '../adapter.ts';
import { cleanEnv, pathWith } from '../clean-env.ts';
import { INTERRUPTED, type LateMessage, type TurnControl } from '../control.ts';
import { GATEWAY, NOT_IN_PLAN_MODE } from '../cli/turn-output.ts';
import { EventQueue } from '../cli/event-queue.ts';
import { harnessHome } from '../cli/home.ts';
import { PluginHooks } from '../cli/hooks.ts';
import {
  asLastSeen,
  directoriesOf,
  isRemote,
  planServers,
  readObject,
  readRecord,
  reportServers,
  repositoryServers,
  serversIn,
  type ServerPlan,
  writeRecord,
} from '../cli/machine-servers.ts';
import { pluginServers, startServer, usedCommand, writePlugins, writeServers } from '../cli/plugins.ts';
import { SecretFilter } from '../cli/redaction.ts';
import { NOTHING_TO_COMPACT } from '../cli/run-turn.ts';
import { type SkillFormat, writeSkills } from '../cli/skills.ts';
import { toolEffect } from '../tool-rules.ts';
import { LimitsUnavailableError } from '../vendor-limits.ts';
import { secretsOf } from '../claude-code/server-entry.ts';
import { FakeActivities } from './activities.ts';
import { FakeConnectors } from './connectors.ts';
import { callGatewayTool, probeServer } from './gateway-client.ts';
import { FAKE_MODELS } from './models.ts';
import { callServerTool } from './server-client.ts';
import { factsFrom, type FakeQuestion, parseScript, type Step } from './script.ts';
import { FakeSession } from './session.ts';
import { fakeServerSignIns } from './server-sign-ins.ts';

const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'] as const;
const SLOW_TICK_MS = 100;
/** The names of tools that change nothing. */
const READING = /^(read|list|get|search)/;

/** A harness without a model: the message text says what the turn does. See the package README. */
export function createFakeHarness(): HarnessAdapter {
  return {
    kind: 'fake',
    capabilities: () => ({
      liveApproval: true,
      interrupt: true,
      resume: true,
      authModes: ['api_key', 'subscription_stored'],
      permissionModes: ['plan', 'ask', 'auto'],
      images: true,
      background: { messages: true, keepsBackground: true },
      compaction: { manual: true, instructions: true },
      // Has no use for subagents that somebody else wrote.
      plugins: { agents: false, hookEvents: [...HOOK_EVENTS] },
    }),
    models: () => FAKE_MODELS,
    prepare: async (turn) => {
      await writePlugins(turn, 'fake');
      await writeSkills(turn, SKILLS);
      const plan = await planTurn(turn);
      const others = plan.used.flatMap(({ name, definition }) =>
        isRemote(definition) ? [] : [{ name, ...definition }],
      );
      await writeServers(turn, { kind: 'fake', login: [], others });
    },
    ownServers: {
      shellEnv: (place) => ({ FAKE_CONFIG_DIR: harnessHome(place, 'fake') }),
      list: async (place, use) => {
        const { reported, plugins } = await readRecord(harnessHome(place, 'fake'));
        return asLastSeen(planServers(await findServers(place), use, plugins).servers, reported);
      },
      remove: async (place, { name, origin }) => {
        const path = join(harnessHome(place, 'fake'), OWN_SERVERS);
        const { mcpServers = {} } = ((await readObject(path, MAX_CONFIG)) ?? {}) as { mcpServers?: object };
        if (origin !== 'user' || !Object.hasOwn(mcpServers, name)) return false;
        const left = Object.entries(mcpServers).filter(([other]) => other !== name);
        await writeFile(path, JSON.stringify({ mcpServers: Object.fromEntries(left) }));
        return true;
      },
    },
    serverSignIns: fakeServerSignIns,
    readLimits: readFakeLimits,
    run,
  };
}

/** In its home: `{"mcpServers": {…}}`, which a person writes in a terminal. */
const OWN_SERVERS = 'servers.json';
const MAX_CONFIG = 1024 * 1024;

const findServers = async (place: HarnessPlace) => [
  ...serversIn(await readObject(join(harnessHome(place, 'fake'), OWN_SERVERS), MAX_CONFIG), 'user'),
  ...(await repositoryServers(await directoriesOf(place.workdir))),
];

/** Its own servers, decided about as for the real ones. */
async function planTurn(turn: TurnContext): Promise<ServerPlan> {
  if (!turn.servers) return { servers: [], used: [] };
  const plugins = pluginServers(turn, 'fake').map(({ key }) => key);
  const home = harnessHome(turn, 'fake');
  await writeRecord(home, { ...(await readRecord(home)), plugins });
  return planServers(await findServers(turn), turn.servers, plugins);
}

/** Looks at each once, and says so when something is new. */
async function newsOfServers(turn: TurnContext): Promise<HarnessEvent[]> {
  const { servers, used } = await planTurn(turn);
  const seen = await Promise.all(
    servers.map(async (server) => {
      const definition = used.find(({ name }) => server.state === 'new' && name === server.name)?.definition;
      if (!definition) return server;
      const state = isRemote(definition)
        ? await probeServer(definition.url, definition.headers)
        : 'connected';
      return { ...server, state, problem: state === 'failed' ? 'it does not answer' : null };
    }),
  );
  const news: HarnessEvent[] = [];
  if (turn.servers) {
    await reportServers(harnessHome(turn, 'fake'), seen, (all) => {
      news.push({ type: 'servers.reported', servers: all });
    });
  }
  return news;
}

/** The fake harness has them in files too, so that they come and go as for the others. */
const SKILLS: SkillFormat = { kind: 'fake', directory: 'skills', reads: () => undefined };

async function* run(turn: TurnInput, control: TurnControl): AsyncGenerator<HarnessEvent> {
  try {
    yield* runScript(turn, control);
  } catch (error) {
    if (!control.signal.aborted) throw error;
    yield { type: 'turn.failed', error: INTERRUPTED };
  }
}

/** The script and its subagents and commands at the same time, in the order in which things happen. */
async function* runScript(turn: TurnInput, control: TurnControl): AsyncGenerator<HarnessEvent> {
  const queue = new EventQueue();
  const activities = new FakeActivities(turn, control, queue);
  const access = (turn.connectors ?? []).flatMap(({ credential }) => credential ?? []);
  const secrets = new SecretFilter(turn.secretEnv, {}, access.flatMap(secretsOf));
  const connectors = new FakeConnectors(turn);
  const hooks = new PluginHooks(turn, {
    ...{ kind: 'fake', login: [], signal: control.signal },
    report: (run) => {
      queue.push(secrets.event({ type: 'hook.ran', ...run }));
    },
  });
  let failure: unknown;
  const script = (async () => {
    for await (const event of followScript(turn, control, { activities, hooks, connectors }))
      queue.push(event);
  })()
    .catch((error: unknown) => {
      failure = error;
    })
    .finally(() => {
      queue.close();
    });
  try {
    yield* queue.drain();
    await script;
  } finally {
    hooks.close();
    activities.close();
  }
  if (failure !== undefined) throw failure as Error;
}

async function* followScript(
  started: TurnInput,
  control: TurnControl,
  parts: { activities: FakeActivities; hooks: PluginHooks; connectors: FakeConnectors },
): AsyncGenerator<HarnessEvent> {
  const { activities, hooks, connectors } = parts;
  let turn = started;
  const sessionId = turn.harnessSessionId ?? `fake-${turn.turnId}`;
  const session = await FakeSession.open(
    turn.stateDir ?? turn.workdir,
    sessionId,
    factsFrom(turn.restore?.text ?? ''),
  );
  if (turn.harnessSessionId === null) yield { type: 'session.started', harnessSessionId: sessionId };
  yield* await newsOfServers(turn);
  yield* await connectors.look();
  const asked = compactCommand(turn.input);
  if (asked) {
    yield* compactOnRequest(turn, asked.instructions);
    return;
  }
  const command = usedCommand(turn.input, turn, 'fake');
  if (command) yield { type: 'command.used', command: command.command };
  const input = command?.text ?? turn.input;
  const context = await hooks.beforeMessage(turn.input);
  // A turn that leaves it to the harness stays as short as it always was.
  if (turn.model !== null) yield { type: 'model.reported', model: turn.model };

  const denied: string[] = [];
  const usage = usageOf(turn);
  const used = { modelUsage: [usage] };
  // A message of images alone asks what the agent got.
  const stepsOf = (text: string): Step[] =>
    text.trim() === '' && (turn.images ?? []).length > 0 ? [{ kind: 'images' }] : parseScript(text);
  const steps = stepsOf(input);
  /** What a message that came while the turn ran wants, with what it comes with. */
  const take = ({ text, images = [], choice }: LateMessage): Step[] => {
    turn = { ...turn, ...choice, images };
    return stepsOf(text);
  };
  for (let index = 0; ; index++) {
    if (activities.isPaused()) {
      const more = await activities.settled();
      if ('ok' in more) {
        yield { type: 'turn.failed', error: INTERRUPTED, ...used };
        return;
      }
      // What it was at is forgotten.
      steps.splice(index, steps.length, ...take(more));
      yield { type: 'message.taken', messageId: more.id };
      index--;
      continue;
    }
    const step = steps[index];
    if (!step) break;
    control.signal.throwIfAborted();
    if (step.kind === 'fail') {
      yield { type: 'turn.failed', error: step.message, ...used };
      return;
    }
    if (step.kind === 'invalid') {
      yield { type: 'turn.failed', error: `invalid directive: ${step.line}` };
      return;
    }

    if (step.kind === 'limit') {
      const [reached] = fakeWindows([100]);
      if (!reached) return;
      yield { type: 'limits.reported', limits: { plan: null, windows: [reached] } };
      const { id: window, minutes, resetsAt } = reached;
      const error = "You've hit your fake limit";
      yield { type: 'turn.failed', error, ...used, limit: { window, minutes, resetsAt } };
      return;
    }
    if (step.kind === 'limits') {
      yield { type: 'limits.reported', limits: { plan: 'fake-plus', windows: fakeWindows(step.used) } };
    }
    if (step.kind === 'autocompact') yield compaction('auto', '');
    if (step.kind === 'usage') {
      usage.inputTokens = step.input;
      usage.outputTokens = step.output;
      if (step.soFar) yield { type: 'usage.reported', modelUsage: [{ ...usage, reportedCostMicros: null }] };
    }

    let reply: string;
    if (step.kind === 'slow') {
      const ticks = yield* runSlow(step.seconds, activities);
      if (ticks === undefined) continue;
      reply = ticks;
    } else if (step.kind === 'ask') {
      reply = yield* askPerson(step.ask, `call-${String(index + 1)}`, turn, control);
    } else {
      const callId = `call-${String(index + 1)}`;
      reply =
        step.kind === 'agent' || step.kind === 'background'
          ? yield* startActivity(step, callId, activities)
          : step.kind === 'tool'
            ? yield* callTool(step, callId, { turn, control, hooks, connectors, denied })
            : step.kind === 'skill'
              ? yield* openSkill(step.name, callId, turn)
              : step.kind === 'context'
                ? context.join('\n\n') || 'no context'
                : await answer(step, turn, session, control.signal);
      // Several that start one after the other have nothing said between them.
      const isLast = index === steps.length - 1;
      if (!isLast && (step.kind === 'agent' || step.kind === 'background')) continue;
      for (const text of reply.match(/\s*\S+/g) ?? []) yield { type: 'message.delta', text };
    }
    // Between two steps it reads what came meanwhile, and does that next.
    const late = activities.nextMessage();
    const isLast = index === steps.length - 1;
    yield { type: 'message.completed', text: reply, final: isLast };
    if (late) {
      yield { type: 'message.taken', messageId: late.id };
      steps.splice(index + 1, 0, ...take(late));
      continue;
    }
    if (!isLast || activities.isPaused()) continue;
    const more = await activities.settled();
    if ('ok' in more) break;
    yield { type: 'message.taken', messageId: more.id };
    steps.push(...take(more));
  }
  for (;;) {
    const { block } = await hooks.ended('Stop', {});
    if (block === undefined) break;
    yield { type: 'message.completed', text: `Going on: ${block}`, final: true };
  }
  yield { type: 'turn.completed', ok: true, denied, ...used };
}

const compaction = (trigger: Compaction['trigger'], keep: string): HarnessEvent => ({
  type: 'conversation.compacted',
  trigger,
  summary: `What was said until now, in short.${keep && ` Kept: ${keep}`}`,
  tokensBefore: 180_000,
  tokensAfter: 6_000,
});

/** It forgets nothing: a later turn can still ask for every fact. */
function* compactOnRequest(turn: TurnInput, keep: string): Generator<HarnessEvent> {
  if (turn.harnessSessionId === null) {
    yield { type: 'turn.failed', error: NOTHING_TO_COMPACT };
    return;
  }
  yield compaction('manual', keep);
  yield { type: 'turn.completed', ok: true, denied: [], modelUsage: [usageOf(turn)] };
}

async function* startActivity(
  step: Extract<Step, { kind: 'agent' | 'background' }>,
  callId: string,
  activities: FakeActivities,
): AsyncGenerator<HarnessEvent, string> {
  const args = step.kind === 'agent' ? { title: step.agent.title } : { command: step.command.command };
  yield { type: 'tool.requested', callId, server: 'fake', tool: step.kind, args };
  if (step.kind === 'agent') await activities.startAgent(step.agent, callId);
  else activities.startCommand(step.command, callId);
  yield { type: 'tool.completed', callId, ok: true, text: 'started' };
  return `Started ${step.kind === 'agent' ? step.agent.title : step.command.command}`;
}

/** Opens a skill like the agents of the real harnesses do, and does as it says: it says it. */
async function* openSkill(
  name: string,
  callId: string,
  turn: TurnInput,
): AsyncGenerator<HarnessEvent, string> {
  yield { type: 'tool.requested', callId, server: 'fake', tool: 'skill', args: { name } };
  const text = await readFile(join(skillsOf(turn), name.replaceAll(':', '.'), 'SKILL.md'), 'utf8').catch(
    () => undefined,
  );
  if (text === undefined) {
    yield { type: 'tool.completed', callId, ok: false, error: `there is no skill ${name}` };
    return `No skill ${name}`;
  }
  yield { type: 'tool.completed', callId, ok: true, text };
  yield { type: 'skill.used', skill: name, callId };
  return text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
}

const skillsOf = (turn: TurnInput) => join(harnessHome(turn, 'fake'), SKILLS.directory);

/** Always the same, except that a resumed session reads its past from the cache. */
const usageOf = ({ model, harnessSessionId }: TurnInput): ModelUsage => ({
  model: model ?? 'fake-standard',
  inputTokens: 1_000,
  cacheReadTokens: harnessSessionId === null ? 0 : 4_000,
  cacheWriteTokens: 0,
  outputTokens: 200,
  reasoningTokens: 50,
  // One model says what it costs, as Claude Code does. The others leave it to the price table, as Codex does.
  reportedCostMicros: model === 'fake-deep' ? 12_500 : null,
});

const WINDOWS = [
  { id: 'five_hour', minutes: 300, resetsInMinutes: 120 },
  { id: 'seven_day', minutes: 10_080, resetsInMinutes: 4_320 },
];
const fakeWindows = (used: readonly number[]): LimitWindow[] =>
  WINDOWS.slice(0, used.length).map(({ id, minutes, resetsInMinutes }, index) => ({
    id,
    scope: null,
    minutes,
    usedPercent: used[index] ?? 0,
    resetsAt: new Date(Date.now() + resetsInMinutes * 60_000).toISOString(),
  }));

/** There is no vendor: the login says what it would answer, as in `synthetic-live-42-7`. */
function readFakeLimits(login: string): Promise<PlanLimits> {
  const used = /-live((?:-\d+)+)$/.exec(login)?.[1];
  if (used === undefined) {
    return Promise.reject(new LimitsUnavailableError('unavailable', 'the login names no numbers'));
  }
  return Promise.resolve({
    plan: 'fake-plus',
    windows: fakeWindows(used.slice(1).split('-').map(Number)),
  });
}

async function answer(
  step: Extract<
    Step,
    {
      kind:
        | 'echo'
        | 'read'
        | 'remember'
        | 'recall'
        | 'restored'
        | 'note'
        | 'model'
        | 'mode'
        | 'usage'
        | 'limits'
        | 'autocompact'
        | 'env'
        | 'write'
        | 'git'
        | 'fingerprint'
        | 'refresh'
        | 'images'
        | 'show'
        | 'skills';
    }
  >,
  turn: TurnInput,
  session: FakeSession,
  signal: AbortSignal,
): Promise<string> {
  switch (step.kind) {
    case 'echo':
      return `Echo: ${step.text}`.trimEnd();
    case 'remember':
      await session.remember(step.key, step.value);
      // Without the value, so a restored conversation holds it only where the user said it.
      return `Remembered ${step.key}`;
    case 'recall':
      return session.recall(step.key) ?? 'UNKNOWN';
    case 'restored':
      return turn.restore?.text ?? 'nothing restored';
    case 'note':
      return turn.note ?? 'no note';
    case 'model':
      return `Model: ${turn.model ?? 'default'}, effort: ${turn.reasoningEffort ?? 'default'}`;
    case 'mode':
      return `Mode: ${turn.permissionMode}`;
    case 'usage':
      return `Using ${String(step.input)} tokens in and ${String(step.output)} out`;
    case 'autocompact':
      return 'The context was full';
    case 'limits':
      return `Limits: ${step.used.join('%, ')}%`;
    case 'read':
      return readFile(placeOf(step.path, turn), 'utf8').then(
        (text) => text.trim(),
        () => `no file ${step.path}`,
      );
    case 'write': {
      const path = placeOf(step.path, turn);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, `${step.text}\n`);
      return `Wrote ${step.path}`;
    }
    case 'git':
      return runGit(step.args, turn.workdir, signal);
    case 'skills': {
      const names = await readdir(skillsOf(turn)).catch(() => []);
      const shown = names.filter((name) => !name.startsWith('.')).sort();
      return `Skills: ${shown.length === 0 ? 'none' : shown.join(', ')}`;
    }
    case 'images':
      return describeImages(turn);
    case 'show':
      return show(step.colour, turn);
    case 'env':
      return Object.hasOwn(turn.secretEnv, step.name) ? 'set' : 'unset';
    case 'fingerprint':
      return fingerprint(turn.secretEnv[step.name]);
    case 'refresh':
      return refresh(step.name, turn.secretEnv, signal);
  }
}

/** From where the turn works. `$YOKE_OUTPUTS/…` is in the directory for outputs, as a shell would have it. */
const placeOf = (path: string, { workdir, env }: TurnInput): string =>
  resolve(
    workdir,
    path.replace(/^\$(\w+)/, (whole, name: string) => env?.[name] ?? whole),
  );

/** Commits, branches and the like, as an agent makes them. It gets nothing of the environment. */
async function runGit(args: readonly string[], cwd: string, signal: AbortSignal): Promise<string> {
  const env = { PATH: process.env['PATH'], GIT_TERMINAL_PROMPT: '0' };
  try {
    await promisify(execFile)('git', args, { cwd, env, signal });
    return `Ran git ${args.find((arg) => /^[a-z][a-z-]*$/.test(arg)) ?? ''}`.trimEnd();
  } catch (error) {
    signal.throwIfAborted();
    const { stderr = '' } = error as { stderr?: string };
    return `git failed: ${stderr.trim().slice(0, 500)}`;
  }
}

/** From the files, so that an answer proves that they arrived whole. */
async function describeImages({ images = [] }: TurnInput): Promise<string> {
  if (images.length === 0) return 'Images: none';
  const seen = await Promise.all(
    images.map(async ({ path, mediaType }) => {
      const content = await readFile(path);
      const digest = createHash('sha256').update(content).digest('hex').slice(0, 8);
      return `${mediaType} ${String(content.length)} bytes ${digest}`;
    }),
  );
  return `Images: ${String(images.length)} (${seen.join('; ')})`;
}

/** Starts a program with a window, as an agent does. It outlives the turn. */
async function show(colour: string, { env, secretEnv, workdir }: TurnInput): Promise<string> {
  const display = { ...env, ...secretEnv }['DISPLAY'];
  if (display === undefined) return 'There is no desktop';
  const program = spawn(
    'xterm',
    ['-bg', colour, '-fg', 'white', '-geometry', '70x20+60+60', '-title', 'Shown by the agent'],
    {
      cwd: workdir,
      env: { PATH: process.env['PATH'], HOME: process.env['HOME'] ?? workdir, DISPLAY: display },
      stdio: 'ignore',
      detached: true,
    },
  );
  try {
    await once(program, 'spawn');
  } catch {
    return 'The program did not start';
  }
  program.unref();
  return `Shown in ${colour}`;
}

/** Tells two values apart without telling either. */
const fingerprint = (value: string | undefined): string =>
  value === undefined ? 'unset' : createHash('sha256').update(value).digest('hex').slice(0, 8);

/** Reads a variable again as a program in the machine would, from the endpoint of the turn. */
async function refresh(name: string, env: TurnInput['secretEnv'], signal: AbortSignal): Promise<string> {
  const url = env['YOKE_CREDENTIALS_URL'];
  if (url === undefined) return 'no credentials endpoint';
  const headers = { authorization: `Bearer ${env['YOKE_CREDENTIALS_TOKEN'] ?? ''}` };
  const response = await fetch(url, { headers, signal });
  const body = (await response.json()) as { values?: Record<string, string>; error?: string };
  return body.values ? fingerprint(body.values[name]) : `refused: ${body.error ?? 'no reason'}`;
}

/** A question to the person, in both of the ways that the real ones have. */
async function* askPerson(
  { question, header, options, multiple, later }: FakeQuestion,
  callId: string,
  turn: TurnInput,
  control: TurnControl,
): AsyncGenerator<HarnessEvent, string> {
  const labels = options.map((label) => ({ label, description: null }));
  const questions = [{ id: 'q1', header, question, options: labels, multiple }];
  const call = { callId, server: 'fake', tool: 'ask' };
  const args = { question, options };
  if (later) {
    yield { type: 'question.asked', callId, questions };
    return 'I will go on when you have answered.';
  }
  yield { type: 'tool.requested', ...call, args };
  const approvalId = `${turn.turnId}:${callId}`;
  yield { type: 'approval.required', approvalId, ...call, args, questions };
  const { decision, answers } = await control.waitForAnswer(approvalId);
  const given = decision === 'allow' ? (answers?.['q1'] ?? []).join(', ') : '';
  yield { type: 'tool.completed', callId, ok: true, text: given || 'nobody answered' };
  return given === '' ? 'Nobody answered' : `Answered: ${given}`;
}

/** Undefined: the main agent was stopped alone. */
async function* runSlow(
  seconds: number,
  activities: FakeActivities,
): AsyncGenerator<HarnessEvent, string | undefined> {
  let reply = '';
  for (let tick = 1; tick <= Math.round((seconds * 1_000) / SLOW_TICK_MS); tick++) {
    try {
      await sleep(SLOW_TICK_MS, undefined, { signal: activities.signal });
    } catch (error) {
      if (activities.isPaused()) return undefined;
      throw error;
    }
    const text = `${tick === 1 ? '' : ' '}tick-${String(tick)}`;
    reply += text;
    yield { type: 'message.delta', text };
  }
  return reply;
}

/** A command as the agent of a real harness runs one: where the turn works, with its environment. */
function runShell(
  command: string,
  { workdir, toolPath, env: given, secretEnv }: TurnInput,
  signal: AbortSignal,
): Promise<{ ok: boolean; text: string }> {
  const env = cleanEnv(process.env, { ...given, ...secretEnv });
  env['PATH'] = pathWith(toolPath, env['PATH']);
  return new Promise((resolve, reject) => {
    execFile('/bin/sh', ['-c', command], { cwd: workdir, env, signal }, (error, stdout, stderr) => {
      if (signal.aborted) {
        reject(error ?? new Error('stopped'));
        return;
      }
      const text = `${stdout}${stderr}`.trim();
      if (error) resolve({ ok: false, text: `${text}\nexit code ${String(error.code)}`.trim() });
      else resolve({ ok: true, text });
    });
  });
}

async function* callTool(
  { server, tool, args }: Extract<Step, { kind: 'tool' }>,
  callId: string,
  {
    turn,
    control,
    hooks,
    connectors,
    denied,
  }: {
    turn: TurnInput;
    control: TurnControl;
    hooks: PluginHooks;
    connectors: FakeConnectors;
    denied: string[];
  },
): AsyncGenerator<HarnessEvent, string> {
  const call = { callId, server, tool, args };
  yield { type: 'tool.requested', ...call };

  // As plugins know the tools of the real ones.
  const name = server !== 'fake' ? `mcp__${server}__${tool}` : tool === 'shell' ? 'Bash' : tool;
  const fields = { tool_name: name, tool_input: args, tool_use_id: callId };
  const before = await hooks.run('PreToolUse', fields, [name]);
  const rule = toolEffect(control.rulesNow(turn.toolRules), server, tool);
  const effect = rule === 'allow' && before.ask !== undefined ? 'ask' : rule;
  let refusal = effect === 'deny' ? 'denied by policy' : before.block;
  // As the real ones: it only reads, and leaves the tools of the gateway to the gateway.
  const { servers, used } = await planTurn(turn);
  const own = used.find(({ name }) => name === server)?.definition;
  const reads = own === undefined && READING.test(tool);
  const planned = turn.permissionMode === 'plan' && server !== GATEWAY && !connectors.has(server) && !reads;
  if (planned) refusal ??= NOT_IN_PLAN_MODE;
  if (effect === 'ask' && refusal === undefined) {
    const approvalId = `${turn.turnId}:${callId}`;
    yield { type: 'approval.required', approvalId, ...call };
    if ((await control.waitForApproval(approvalId)) === 'deny') refusal = 'declined by user';
  }
  if (refusal !== undefined) {
    denied.push(`${server}/${tool}`);
    yield { type: 'tool.completed', callId, ok: false, error: refusal };
    return `${server}/${tool} was not run: ${refusal}`;
  }
  const completed = async (ok: boolean, text: string): Promise<HarnessEvent> => {
    const after = await hooks.run('PostToolUse', { ...fields, tool_response: text }, [name]);
    const all = [text, ...after.context, ...(after.block === undefined ? [] : [after.block])].join('\n');
    return { type: 'tool.completed', callId, ok, ...(ok ? { text: all } : { error: all }) };
  };
  if (connectors.has(server)) {
    const { ok, text } = await connectors.call(server, { name: tool, args }, control.signal);
    yield await completed(ok, text);
    yield* await connectors.look();
    return ok ? `${server}/${tool} ran: ${text}` : `${server}/${tool} failed: ${text}`;
  }
  if (own && isRemote(own)) {
    const call = { name: tool, args };
    const { ok, text } = await callGatewayTool(own.url, call, control.signal, own.headers);
    yield await completed(ok, text);
    return ok ? `${server}/${tool} ran: ${text}` : `${server}/${tool} failed: ${text}`;
  }
  if (!own && servers.some(({ name }) => name === server)) {
    yield await completed(false, 'there is no such tool');
    return `${server}/${tool} failed: there is no such tool`;
  }
  const started = own
    ? startServer(turn, 'fake', server)
    : pluginServers(turn, 'fake').find(({ key }) => key === server);
  if (started) {
    const env = cleanEnv(process.env, { ...turn.env, ...turn.secretEnv });
    const place = { cwd: turn.workdir, env, signal: control.signal };
    const { ok, text } = await callServerTool(started, { name: tool, args }, place);
    yield await completed(ok, text);
    return ok ? `${server}/${tool} ran: ${text}` : `${server}/${tool} failed: ${text}`;
  }
  if (server === 'yoke' && turn.gatewayUrl !== null) {
    const { ok, text } = await callGatewayTool(turn.gatewayUrl, { name: tool, args }, control.signal);
    yield await completed(ok, text);
    return ok ? `${server}/${tool} ran` : `${server}/${tool} failed: ${text}`;
  }
  if (server === 'fake' && tool === 'shell') {
    const { ok, text } = await runShell(
      String((args as { command?: unknown }).command),
      turn,
      control.signal,
    );
    yield await completed(ok, text);
    return text;
  }
  const text = `${server}:${tool}:${JSON.stringify(args)}`;
  yield await completed(true, text);
  return `${server}/${tool} ran`;
}
