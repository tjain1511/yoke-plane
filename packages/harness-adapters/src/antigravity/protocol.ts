import type {
  AgentChoice,
  AgentQuestion,
  ConnectorsReported,
  MachineServer,
  ModelUsage,
  TurnConnector,
} from '@yoke/contracts';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { TurnImage } from '../adapter.ts';
import type { JsonObject } from '../cli/json-lines.ts';
import type { TurnIo, TurnProtocol } from '../cli/run-turn.ts';
import type { ActivityEnd } from '../cli/running-activities.ts';
import { DENIED_BY_POLICY, NOT_IN_PLAN_MODE, type ToolCall, type Verdict } from '../cli/turn-output.ts';
import { TurnInterruptedError } from '../control.ts';
import { toolEffect } from '../tool-rules.ts';
import type { KnownCall, ReadCall } from './calls.ts';
import { isRefused, toolsKnown, toolsOf } from './connectors.ts';
import { byModel, commandEnd, Conversations, nothingUsed } from './conversations.ts';
import { limitOf, parseUsage, planOf, USAGE_ARGS } from './limits.ts';
import { mayBeHeld } from './permissions.ts';
import { chosenModel, type OfferedModels, offeredModels } from './models.ts';
import { commandResult, readsOwnFile, savedResult, textArg } from './results.ts';

/** How often its own records are read, for what the protocol does not say. */
const RECORDS_MS = 500;
/** What the CLI does with a refusal is end its turn. The agent then has to be told to go on. */
const GO_ON = 'The last action was declined. Do not try it again. Go on without it, or say what you need.';
/** In case an agent is refused without end. */
const MOST_REFUSALS = 25;
const MODEL_ERROR = /^\s*⚠ agent executor error:\s*/;

/** What the CLI tells a hook before a tool. */
const BeforeTool = z.object({
  conversationId: z.string(),
  rootConversationId: z.string(),
  toolCall: z.object({
    id: z.string(),
    name: z.string(),
    args: z.record(z.string(), z.unknown()).default({}),
  }),
});
/** For the protocol to tell of a call that a hook asks about, which come on different ways. */
const TOLD_MS = 1_000;
const RequestId = z.union([z.string(), z.number()]);
type RequestId = z.infer<typeof RequestId>;
const Response = z.object({
  id: RequestId,
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});
const Opened = z.object({ sessionId: z.string().optional() });

const ToolUpdate = z.object({
  toolCallId: z.string(),
  name: z.string().default('tool'),
  rawInput: z.record(z.string(), z.unknown()).default({}),
  status: z.string().optional(),
  rawOutput: z.unknown().optional(),
});
const TurnUsage = z.object({
  inputTokens: z.number().default(0),
  outputTokens: z.number().default(0),
  cachedReadTokens: z.number().default(0),
  thoughtTokens: z.number().default(0),
});
type TurnUsage = z.infer<typeof TurnUsage>;
const Update = z.discriminatedUnion('sessionUpdate', [
  z.object({
    sessionUpdate: z.literal('agent_message_chunk'),
    content: z.object({ text: z.string() }),
    messageId: z.string().optional(),
  }),
  ToolUpdate.extend({ sessionUpdate: z.literal('tool_call') }),
  ToolUpdate.extend({ sessionUpdate: z.literal('tool_call_update') }),
  z.object({
    sessionUpdate: z.literal('usage_update'),
    _meta: z.object({ antigravity: z.object({ turnUsage: TurnUsage }) }),
  }),
]);
/** Of a subagent, once it was told something through its own session. */
const InSession = z.object({ sessionId: z.string() });
const Permission = z.object({ toolCall: ToolUpdate });
/** The tool with which it asks a person. It ends the prompt, and takes the next one as the answer. */
const QUESTIONS = 'ask_question';
const Questions = z.object({
  questions: z
    .array(
      z.object({
        question: z.string(),
        options: z.array(z.string()).max(50).default([]),
        is_multi_select: z.boolean().default(false),
      }),
    )
    .min(1)
    .max(20),
});
/** A call of a subagent has the conversation of that one in front. */
const OF_AGENT = /^([0-9a-f-]{36}):(.+)$/;
const CommandOutput = z.object({
  output: z.string().default(''),
  exit_code: z.number().nullable().default(null),
});

export interface AntigravityTurn {
  text: string;
  /** The message is `/compact`, a command that the CLI offers over this protocol. */
  compact?: boolean;
  images: readonly TurnImage[];
  cwd: string;
  home: string;
  /** The conversation to continue, or null for a new one. */
  sessionId: string | null;
  choice: AgentChoice;
  /** The MCP servers whose tools the CLI has to know before the message. */
  servers: readonly string[];
  /** The servers of the machine and of the repository. Those that are `new` are used. */
  own: readonly MachineServer[];
  /** One of those that did not answer, with what is wrong with it. */
  whyMissing: (server: MachineServer) => Promise<MachineServer>;
  report: (servers: MachineServer[]) => Promise<void>;
  /** Those that the CLI connects to itself, and those of the turn that it cannot use. */
  connectors: readonly TurnConnector[];
  missing: ConnectorsReported['missing'];
  readCall: ReadCall;
  /** Signed in with a plan, which has limits. */
  subscribed: boolean;
}

/** No rule could decide about it. */
const UNCLEAR = 'several MCP servers have a tool that is called like this, or none has';
const ACCESS_ENDED =
  'its access ended while the agent worked, and Antigravity takes another one only with the next message';

interface OpenCall {
  call: KnownCall;
  background: boolean;
}

/** The Agent Client Protocol, as `agy acp` speaks it: JSON-RPC, one process for each turn. */
export function connectAntigravity(io: TurnIo, turn: AntigravityTurn): TurnProtocol {
  const { output, activities } = io;
  const pending = new Map<
    RequestId,
    { resolve: (result: unknown) => void; reject: (error: Error) => void }
  >();
  /** Calls of the main agent that are not done. */
  const calls = new Map<string, OpenCall>();
  /** Calls whose refusal has its reason already. */
  const answered = new Set<string>();
  /** Calls that were allowed before the CLI asked about them, by its own ID. */
  const allowed = new Set<string>();
  /** Commands that a person stopped. */
  const stopped = new Set<string>();
  /** What the answers of the main agent used, in their order, and the last count of the CLI. */
  const used: TurnUsage[] = [];
  let counted: TurnUsage = TurnUsage.parse({});
  let message: { id: string | undefined; text: string } | undefined;
  let session: string | undefined;
  let defaultModel: string | null = null;
  let offered: OfferedModels | undefined;
  let rules = turn.choice.toolRules;
  let nextId = 0;
  /** The prompt that the CLI works on. It answers one at once when another comes. */
  let prompting = false;
  let latest = 0;
  /** Subagents whose own session is open. */
  const opened = new Map<string, Promise<unknown>>();
  /** One, or a command of one, was stopped, of which the CLI tells the main agent nothing: it would wait for ever. */
  let abandoned = false;
  let declined = false;
  let failure: string | undefined;
  let idleSince = 0;
  const closing = new AbortController();

  /** A person stopped the turn, and with it all that runs. The end of the turn says so of each. */
  let interrupting = false;
  const ended = (id: string, end: ActivityEnd) => {
    if (interrupting) return;
    // The agent hears of it, and goes on by itself: in this prompt, or without one.
    if (prompting) activities.working();
    else activities.expectFollowUp(id);
    activities.ended(id, end);
  };
  const endedUnheard = (id: string, end: ActivityEnd) => {
    abandoned = true;
    activities.ended(id, end);
  };
  let compacted = false;
  const conversations = new Conversations(turn.home, {
    readCall: turn.readCall,
    output,
    activities,
    ended,
    endedUnheard,
    findCommand: (line) => io.findCommand(line),
    compacted: (summary) => {
      const trigger = turn.compact && !compacted ? 'manual' : 'auto';
      compacted = true;
      io.compacted({ trigger, summary, tokensBefore: null, tokensAfter: null });
    },
    stopAgent: (id) => {
      toAgent(id, () => {
        io.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: id } });
        conversations.agentStopped(id);
      });
    },
  });
  /** A subagent has a session like any other, which has to be opened before it can be used. */
  const toAgent = (id: string, act: () => void) => {
    const place = { sessionId: id, cwd: turn.cwd, mcpServers: [] };
    const ready = opened.get(id) ?? request('session/resume', place);
    opened.set(id, ready);
    // One that cannot be opened goes on as it did.
    ready.then(act, () => opened.delete(id));
  };
  /** What the agent goes on about, once a prompt is over. */
  const goesOn = () => {
    idleSince = 0;
    broken = false;
    for (const id of expected) activities.followedUp(id);
    expected.clear();
    activities.working();
  };
  const expected = new Set<string>();

  const request = (method: string, params: JsonObject): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      io.send({ jsonrpc: '2.0', id, method, params });
    });

  const missing = [...turn.missing];
  const reportConnectors = async () => {
    for (const { id, name } of turn.connectors) {
      const tools = await toolsOf(turn.home, name);
      if (tools === undefined) missing.push({ id, code: 'unavailable', reason: 'it did not answer in time' });
    }
    if (turn.connectors.length > 0 || missing.length > 0) output.connectors([...missing]);
  };
  const connectorFailed = (name: string, error: string) => {
    const id = turn.connectors.find((one) => one.name === name)?.id;
    if (id === undefined || !isRefused(error) || missing.some((one) => one.id === id)) return;
    missing.push({ id, code: 'unavailable', reason: ACCESS_ENDED });
    output.connectors([...missing]);
  };

  const settleMessage = () => {
    if (message) output.message(message.text.trimEnd());
    message = undefined;
  };

  const reportUsage = () => {
    let last = conversations.models.find((name) => name !== null) ?? defaultModel;
    const parts = used.map((tokens, index): ModelUsage => {
      last = conversations.models[index] ?? last;
      return {
        ...nothingUsed(last),
        inputTokens: tokens.inputTokens,
        cacheReadTokens: tokens.cachedReadTokens,
        outputTokens: tokens.outputTokens,
        reasoningTokens: tokens.thoughtTokens,
      };
    });
    const sums = byModel([...parts, ...conversations.used]);
    output.usage(sums);
    output.usageSoFar(sums);
  };

  const readRecords = () => {
    conversations.scan();
    const answering = conversations.models.findLast((name) => name !== null);
    if (answering) output.model(answering);
    // One whose call the protocol has not told of yet waits for it.
    const left = conversations.tasks.splice(0);
    for (const task of left) {
      const { tool, args, output: read } = task;
      const line = textArg(args, 'CommandLine');
      const [id, open] =
        [...calls].find(
          ([, one]) =>
            !one.background && one.call.tool === tool && textArg(one.call.args, 'CommandLine') === line,
        ) ?? [];
      if (id === undefined || !open) {
        conversations.tasks.push(task);
        continue;
      }
      open.background = true;
      const title = line ?? tool;
      const end = line === undefined ? undefined : io.findCommand(line);
      activities.started(
        {
          ...{ id, kind: 'background_command', title, detail: title, callId: id, parentId: null },
          reports: 'progress',
        },
        end &&
          (() => {
            stopped.add(id);
            end();
          }),
      );
      activities.reportOutput(id, read);
    }
    if (used.length > 0) reportUsage();
  };

  const timer = setInterval(() => {
    readRecords();
    if (!conversations.idle || broken || interrupting) idleSince = 0;
    // Its words may still be on their way when they are in the record.
    else if (++idleSince >= 2 && (prompting ? activities.any || abandoned : session !== undefined)) {
      settleMessage();
      activities.answered({ ok: true });
    }
  }, RECORDS_MS);

  /** False: another one came before the agent was done with this. */
  const prompt = async (parts: readonly object[]): Promise<boolean> => {
    const mine = ++latest;
    conversations.idle = false;
    counted = TurnUsage.parse({});
    declined = false;
    prompting = true;
    try {
      await request('session/prompt', { sessionId: session, prompt: parts });
    } finally {
      if (mine === latest) prompting = false;
    }
    if (mine !== latest) return false;
    settleMessage();
    readRecords();
    conversations.endAgents();
    for (const [id, { background }] of calls) {
      if (background) continue;
      // It asked in words, because nobody can answer a form here.
      output.toolCompleted(id, { ok: true, text: '' });
      calls.delete(id);
    }
    return true;
  };

  /** What the agent does about a message, until it is done with it or has another one. */
  const converse = async (parts: readonly object[]) => {
    let over = await prompt(parts);
    for (
      let refusals = 1;
      over && declined && failure === undefined && refusals < MOST_REFUSALS;
      refusals++
    ) {
      over = await prompt([{ type: 'text', text: GO_ON }]);
    }
    if (!over) return;
    if (interrupting) {
      io.finish({ ok: false, error: 'interrupted' });
      return;
    }
    if (failure !== undefined) throw new Error(failure);
    activities.answered({ ok: true });
  };
  let begun: () => void = () => undefined;
  const begins = new Promise<void>((resolve) => {
    begun = resolve;
  });

  const run = async () => {
    await request('initialize', { protocolVersion: 1, clientCapabilities: {} });
    // The connectors are in a file, which can also say how long a call may take.
    const place = { cwd: turn.cwd, mcpServers: [] };
    const opened = await (turn.sessionId === null
      ? request('session/new', place)
      : request('session/resume', { sessionId: turn.sessionId, ...place }));
    const id = Opened.parse(opened).sessionId ?? turn.sessionId;
    if (id === null) throw new Error('Antigravity did not name its session');
    output.session(id);
    conversations.open(id, turn.sessionId !== null);
    offered = offeredModels(opened);
    const modelId = chosenModel(turn.choice.model, turn.choice.reasoningEffort, offered);
    if (modelId !== null) await request('session/set_model', { sessionId: id, modelId });
    defaultModel = modelId ?? offered?.models.currentModelId ?? null;
    const own = turn.own.filter(({ state }) => state === 'new').map(({ name }) => name);
    await Promise.all(
      [...turn.servers, ...own, ...turn.connectors.map(({ name }) => name)].map((server) =>
        toolsKnown(turn.home, server, closing.signal),
      ),
    );
    await reportConnectors();
    await turn.report(
      await Promise.all(
        turn.own.map(async (server): Promise<MachineServer> => {
          if (server.state !== 'new') return server;
          const tools = await toolsOf(turn.home, server.name);
          return tools === undefined ? turn.whyMissing(server) : { ...server, state: 'connected', tools };
        }),
      ),
    );
    session = id;
    if (turn.subscribed) {
      io.ask(USAGE_ARGS)
        .then((answer) => {
          output.limits(parseUsage(answer, planOf(opened)));
        })
        .catch(() => undefined);
    }
    const conversation = converse(await partsOf(turn.text, turn.images, turn.compact));
    begun();
    await conversation;
  };

  /** The agent broke off, and does nothing until it gets another message. */
  let broken = false;
  const working = async (work: Promise<void>) => {
    broken = false;
    try {
      await work;
    } catch (error) {
      if (error instanceof TurnInterruptedError) throw error;
      const words = error instanceof Error ? error.message : 'unknown error';
      const limit = limitOf(words);
      failure = undefined;
      broken = true;
      activities.failed({ ok: false, error: reasonOf(words), ...(limit && { limit }) });
    }
  };
  io.background(() => working(run()));

  /** One that the login does not have is not worth the work in the background: it stays with its model. */
  const choose = async ({ model, reasoningEffort, toolRules }: AgentChoice) => {
    rules = toolRules;
    try {
      const modelId = chosenModel(model, reasoningEffort, offered) ?? offered?.models.currentModelId;
      if (modelId !== undefined) await request('session/set_model', { sessionId: session, modelId });
    } catch (error) {
      const words = error instanceof Error ? error.message : 'unknown error';
      output.message(`The model stays as it was. ${words}`);
    }
  };

  const ownFile = ({ server, tool, args }: OpenCall['call']) =>
    readsOwnFile(tool, args, turn.home) && toolEffect(rules, server, tool) !== 'deny';

  /** The protocol names a call of a subagent after both. */
  const callOf = (agent: string | undefined, id: string, known: OpenCall['call']): ToolCall =>
    agent === undefined
      ? known
      : { ...known, callId: conversations.callOf(agent, `${agent}:${id}`, known), activityId: agent };

  const authorize = async (input: JsonObject): Promise<Verdict> => {
    const asked = BeforeTool.safeParse(input);
    // The CLI then asks by itself, as it does when a hook fails.
    if (!asked.success) return { allow: true };
    const { conversationId, rootConversationId, toolCall: started } = asked.data;
    const known = turn.readCall(started.id, started.name, started.args);
    if (known.isUnclear) {
      answered.add(known.callId);
      return output.refuse(known, UNCLEAR);
    }
    if (!mayBeHeld(known) || ownFile(known)) return { allow: true };
    const agent = conversationId === rootConversationId ? undefined : conversationId;
    if (agent === undefined) {
      const until = Date.now() + TOLD_MS;
      while (!calls.has(started.id) && Date.now() < until) await sleep(10);
      settleMessage();
    }
    const call = callOf(agent, started.id, known);
    const verdict = await output.authorize(call);
    if (verdict.allow) allowed.add(started.id);
    else answered.add(call.callId);
    return verdict;
  };

  const onPermission = (id: RequestId, params: unknown) => {
    const asked = Permission.safeParse(params);
    const respond = (outcome: object) => {
      io.send({ jsonrpc: '2.0', id, result: { outcome } });
    };
    if (!asked.success) {
      respond({ outcome: 'cancelled' });
      return;
    }
    const { toolCallId, name, rawInput } = asked.data.toolCall;
    const from = InSession.safeParse(params).data?.sessionId;
    const own = from === undefined || from === session ? [] : [undefined, from, toolCallId];
    const [, agent, inner] = OF_AGENT.exec(toolCallId) ?? own;
    const known = turn.readCall(toolCallId, name, rawInput);
    if (known.isUnclear) {
      declined = true;
      respond({ outcome: 'selected', optionId: 'deny' });
      return;
    }
    if (allowed.delete(inner ?? toolCallId) || ownFile(known)) {
      respond({ outcome: 'selected', optionId: 'allow' });
      return;
    }
    const call = callOf(agent, inner ?? toolCallId, known);
    if (agent === undefined) settleMessage();
    io.background(async () => {
      try {
        const { allow } = await output.authorize(call);
        if (!allow) {
          declined = true;
          answered.add(call.callId);
        }
        respond({ outcome: 'selected', optionId: allow ? 'allow' : 'deny' });
      } catch (error) {
        respond({ outcome: 'cancelled' });
        throw error;
      }
    });
  };

  const onTool = (
    { toolCallId: id, name, rawInput, status, rawOutput }: z.infer<typeof ToolUpdate>,
    isNew: boolean,
  ) => {
    if (OF_AGENT.test(id)) return;
    if (isNew && !calls.has(id)) {
      settleMessage();
      if (!prompting) goesOn();
      const call = turn.readCall(id, name, rawInput);
      calls.set(id, { call, background: false });
      output.toolRequested(call);
      const asked = name === QUESTIONS ? Questions.safeParse(rawInput) : undefined;
      if (asked?.success) output.questionAsked(id, asked.data.questions.map(toQuestion));
      if (name === 'invoke_subagent') conversations.startsAgent(id);
    }
    const open = calls.get(id);
    // One of an earlier turn, that was never answered.
    if (!open || (status !== 'completed' && status !== 'failed')) return;
    const { call } = open;
    // Whether it went on in the background must be known before it is forgotten.
    readRecords();
    calls.delete(id);
    const command = name === 'run_command' ? CommandOutput.safeParse(rawOutput).data : undefined;
    if (command) {
      const { result, exitCode } = commandResult(command.output, command.exit_code);
      output.toolCompleted(
        id,
        status === 'failed' && result.ok ? { ok: false, error: notRun(result.text) } : result,
      );
      if (open.background) endBackground(id, exitCode);
      return;
    }
    const text = typeof rawOutput === 'string' ? rawOutput : undefined;
    if (status === 'completed') {
      const full = text === undefined ? {} : { text: savedResult(text, turn.home) };
      output.toolCompleted(id, { ok: true, ...full });
    } else {
      if (text?.startsWith('permission check failed') && !answered.has(id)) {
        const denied = toolEffect(rules, call.server, call.tool) === 'deny';
        output.refuse(call, denied ? DENIED_BY_POLICY : NOT_IN_PLAN_MODE);
      }
      connectorFailed(call.server, text ?? '');
      output.toolCompleted(id, { ok: false, error: notRun(text) });
    }
    if (open.background) endBackground(id, null);
  };
  const notRun = (text = ''): string =>
    text || (declined ? 'not run, because another action was declined' : 'the tool failed');
  const endBackground = (id: string, exitCode: number | null) => {
    if (!prompting) expected.add(id);
    ended(id, commandEnd(exitCode, stopped.delete(id)));
  };

  const onUpdate = (update: z.infer<typeof Update>) => {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const { messageId } = update;
        const { text } = update.content;
        if (MODEL_ERROR.test(text)) {
          failure = text.replace(MODEL_ERROR, '').trim();
          return;
        }
        if (!prompting) goesOn();
        declined = false;
        if (message && message.id !== messageId) settleMessage();
        // It may be about something that the records say has ended.
        if (!message && activities.any) readRecords();
        const added = message ? text : text.trimStart();
        if (added === '') return;
        message = { id: messageId, text: (message?.text ?? '') + added };
        output.delta(added);
        return;
      }
      case 'usage_update': {
        const now = update._meta.antigravity.turnUsage;
        const more = {
          inputTokens: now.inputTokens - counted.inputTokens,
          outputTokens: now.outputTokens - counted.outputTokens,
          cachedReadTokens: now.cachedReadTokens - counted.cachedReadTokens,
          thoughtTokens: now.thoughtTokens - counted.thoughtTokens,
        };
        counted = now;
        if (Object.values(more).every((tokens) => tokens >= 0) && Object.values(more).some(Boolean)) {
          used.push(more);
          readRecords();
        }
        return;
      }
      default:
        onTool(update, update.sessionUpdate === 'tool_call');
    }
  };

  return {
    onMessage: (received) => {
      const { method, params } = received;
      if (typeof method !== 'string') {
        const answer = Response.safeParse(received);
        if (!answer.success) return;
        const { id, result, error } = answer.data;
        const waiting = pending.get(id);
        pending.delete(id);
        if (error) waiting?.reject(new Error(error.message));
        else waiting?.resolve(result);
        return;
      }
      const id = RequestId.safeParse(received['id']);
      if (id.success) {
        if (method === 'session/request_permission') onPermission(id.data, params);
        else {
          const error = { code: -32601, message: 'not supported' };
          io.send({ jsonrpc: '2.0', id: id.data, error });
        }
        return;
      }
      if (method !== 'session/update') return;
      // What a subagent does is in the records, which also have it when nobody opened its session.
      const from = InSession.safeParse(params).data?.sessionId;
      if (from !== undefined && opened.has(from)) return;
      const update = Update.safeParse((params as { update?: unknown } | undefined)?.update);
      if (update.success) onUpdate(update.data);
    },
    interrupt: () => {
      interrupting = true;
      if (session === undefined) io.finish({ ok: false, error: 'interrupted' });
      else io.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: session } });
      // Between two prompts there is nothing that would confirm it.
      if (!prompting) io.finish({ ok: false, error: 'interrupted' });
    },
    // With a prompt open it is read after the step that the agent is at.
    message: ({ text, images, choice }, taken) => {
      io.background(async () => {
        await begins;
        const parts = await partsOf(text, images);
        if (choice) await choose(choice);
        idleSince = 0;
        const answer = working(converse(parts));
        taken();
        await answer;
      });
    },
    authorize,
    messageActivity: (id, text) => {
      toAgent(id, () => {
        // Its end is in the records too.
        const prompt = [{ type: 'text', text: plainText(text) }];
        request('session/prompt', { sessionId: id, prompt }).catch(() => undefined);
      });
    },
    close: () => {
      clearInterval(timer);
      closing.abort();
    },
  };
}

/**
 * The CLI runs a message that starts with `/name` as a command of its own, which can change the settings of
 * the session or answer in place of the agent. Something that nobody sees in front of it prevents that.
 */
export const plainText = (text: string): string => (/^\s*\//.test(text) ? `\u200b${text}` : text);

async function partsOf(
  message: string,
  images: readonly TurnImage[] = [],
  /** It is a command that the CLI is to run. */
  isCommand = false,
): Promise<object[]> {
  const files = images.map(async ({ path, mediaType }) => ({
    type: 'image',
    mimeType: mediaType,
    data: await readFile(path, 'base64'),
  }));
  const text = isCommand ? message : plainText(message);
  return [...(await Promise.all(files)), ...(text === '' ? [] : [{ type: 'text', text }])];
}

/** Google refuses a login that was revoked, or not used for six months. Its own words do not say so. */
const reasonOf = (error: string): string =>
  /^authentication (?:failed|required)/i.test(error)
    ? 'Google did not accept the stored login of Antigravity (authentication failed). Sign in again under Settings, Harness accounts.'
    : error;

/** It writes which answer it recommends in front of it. */
const toQuestion = (
  { question, options, is_multi_select: multiple }: z.infer<typeof Questions>['questions'][number],
  index: number,
): AgentQuestion => ({
  id: String(index + 1),
  header: null,
  question: question.slice(0, 4_000),
  options: options.map((label) => ({ label: label.slice(0, 1_000), description: null })),
  multiple,
});
