import type { AgentChoice, AgentQuestion, ModelUsage } from '@yoke/contracts';
import { z } from 'zod';
import type { JsonObject } from '../cli/json-lines.ts';
import { OutputBuffer } from '../cli/file-tail.ts';
import { shownCommand } from '../cli/reading.ts';
import { PAUSED, type TurnIo, type TurnProtocol } from '../cli/run-turn.ts';
import type { ToolCall, ToolResult, Verdict } from '../cli/turn-output.ts';
import { runsUnattended } from '../tool-rules.ts';
import {
  CodexLimits,
  isLimitError,
  LimitsRead,
  LimitsUpdated,
  ThreadTokens,
  TokensUpdated,
} from './limits.ts';
import { trustHooks } from './plugins.ts';
import { ServerStates, type ServersOfTurn } from './server-states.ts';

const SERVER = 'codex';
/** How much of a command's output is held, for whoever wants to see more than its end. */
const OUTPUT_CHARS = 512 * 1024;

const Item = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('agentMessage'),
    id: z.string(),
    text: z.string(),
    /** Set when the message asks these. The agent goes on, and takes the next message as the answer. */
    questions: z
      .array(z.object({ title: z.string(), options: z.array(z.string()).nullish() }))
      .nullish()
      .catch(undefined),
  }),
  /** What the plan mode proposes. It is not repeated in a message. */
  z.object({ type: z.literal('plan'), id: z.string(), text: z.string() }),
  z.object({
    type: z.literal('mcpToolCall'),
    id: z.string(),
    server: z.string(),
    tool: z.string(),
    status: z.string(),
    arguments: z.unknown().optional(),
    result: z.object({ content: z.array(z.unknown()) }).nullish(),
    error: z.object({ message: z.string() }).nullish(),
  }),
  z.object({
    type: z.literal('commandExecution'),
    id: z.string(),
    command: z.string(),
    cwd: z.string(),
    status: z.string(),
    aggregatedOutput: z.string().nullish(),
    exitCode: z.number().nullish(),
    /** Names it for as long as it runs. */
    processId: z.string().nullish(),
  }),
  z.object({
    type: z.literal('fileChange'),
    id: z.string(),
    changes: z.array(z.unknown()),
    status: z.string(),
  }),
  z.object({ type: z.literal('reasoning'), id: z.string() }),
  /** It replaces the older part of the conversation, by itself or on request. What is left of that is encrypted. */
  z.object({ type: z.literal('contextCompaction'), id: z.string() }),
  /** What became of another agent, which has a thread of its own. */
  z.object({
    type: z.literal('subAgentActivity'),
    id: z.string(),
    kind: z.string(),
    agentThreadId: z.string(),
    agentPath: z.string().nullish(),
    model: z.string().nullish(),
  }),
  z.object({ type: z.literal('webSearch'), id: z.string(), query: z.string().optional() }),
]);
type Item = z.infer<typeof Item>;
type Command = Extract<Item, { type: 'commandExecution' }>;
type ToolItem = Exclude<
  Item,
  { type: 'agentMessage' | 'plan' | 'reasoning' | 'contextCompaction' | 'subAgentActivity' }
>;

const inThread = { threadId: z.string() };
const ItemEvent = z.object({ ...inThread, item: Item });
const Delta = z.object({ ...inThread, delta: z.string() });
const OutputDelta = Delta.extend({ itemId: z.string() });
const TurnEvent = z.object({
  ...inThread,
  turn: z.object({
    id: z.string(),
    status: z.string(),
    error: z.object({ message: z.string(), codexErrorInfo: z.unknown() }).nullish(),
  }),
});

const McpApproval = z.object({
  threadId: z.string().nullish(),
  serverName: z.string(),
  _meta: z.object({
    codex_approval_kind: z.literal('mcp_tool_call'),
    tool_name: z.string(),
    tool_params: z.unknown().optional(),
  }),
});
const CommandApproval = z.object({
  threadId: z.string().optional(),
  itemId: z.string(),
  command: z.string().nullish(),
  cwd: z.string().nullish(),
});
const FileApproval = z.object({ threadId: z.string().optional(), itemId: z.string() });

const RequestId = z.union([z.string(), z.number()]);
type RequestId = z.infer<typeof RequestId>;
const Response = z.object({
  id: RequestId,
  result: z.unknown().optional(),
  error: z.object({ message: z.string() }).optional(),
});
const ThreadResult = z.object({
  thread: z.object({ id: z.string() }),
  model: z.string().optional(),
  collaborationMode: z.object({ mode: z.string() }).nullish().catch(undefined),
});
const ModelList = z.object({ data: z.array(z.object({ model: z.string(), isDefault: z.boolean() })) });
const Rerouted = z.object({ ...inThread, toModel: z.string() });
const TurnResult = z.object({ turn: z.object({ id: z.string() }) });

export interface CodexTurn {
  text: string;
  /** The message is `/compact`, which Codex has a method for. As text the model would get it. */
  compact?: boolean;
  /** The paths of files. */
  images: readonly string[];
  cwd: string;
  /** The HOME with hooks that this turn wrote, or null without any. */
  hooksIn: string | null;
  /** The thread to continue, or null for a new one. */
  threadId: string | null;
  /** Which also says whether it asks about nothing, or about every command, change and connector. */
  choice: AgentChoice;
  /** Signed in with a plan, which has limits. A key has none that Codex could read. */
  subscribed: boolean;
  servers: ServersOfTurn;
}

/** JSON-RPC with `codex app-server`: one connection per turn. */
export function connectCodex(io: TurnIo, turn: CodexTurn): TurnProtocol {
  const { text, compact = false, images, cwd, threadId, subscribed } = turn;
  const { output, activities } = io;
  const pending = new Map<
    RequestId,
    { resolve: (result: unknown) => void; reject: (error: Error) => void }
  >();
  /** MCP calls that may still get an approval request, which names the tool but not the call. */
  const unasked: ToolCall[] = [];
  const changes = new Map<string, unknown>();
  let nextId = 0;
  let active: { threadId: string; turnId: string } | undefined;
  /** Whether the main agent is at work. */
  let working = true;
  /** Whether the main thread is in the plan mode of Codex. */
  let planning = false;
  let pausing = false;
  let begun: () => void = () => undefined;
  /** When the message of the turn is with the agent. */
  const begins = new Promise<void>((resolve) => {
    begun = resolve;
  });
  let mainThread: string | undefined;
  let mainModel: string | null = null;
  /** What the model of the main thread had to read last, and had before it began to compact. */
  let context: number | null = null;
  let contextBefore: number | null = null;
  const limits = new CodexLimits();
  /** By thread: subagents have their own. */
  const tokens = new Map<string, ThreadTokens>();
  const tokensOf = (thread: string): ThreadTokens => {
    const known = tokens.get(thread) ?? new ThreadTokens();
    tokens.set(thread, known);
    return known;
  };
  /** Commands that run, by item, with the thread that started them. */
  const commands = new Map<string, { item: Command; thread: string; output: OutputBuffer }>();
  /** Subagents by thread: what to call them, and the last thing that they said. */
  const agents = new Map<
    string,
    { title: string; model: string | null; parentId: string | null; said: string | null }
  >();
  /** Activities that were asked to stop. Codex then says that they failed. */
  const stopped = new Set<string>();
  const activityOf = (thread: string | null | undefined) =>
    thread && thread !== mainThread && agents.has(thread) ? { activityId: thread } : undefined;
  const reportModel = (name: string) => {
    mainModel = name;
    output.model(name);
  };

  /** The updates name neither the plan nor the limits of other models. Not awaited, and may fail. */
  const readLimits = async () => {
    const answer = await request('account/rateLimits/read', { excludeResetCreditDetails: true }, 'limits');
    const { rateLimits, rateLimitsByLimitId } = LimitsRead.parse(answer);
    output.limits(limits.add(rateLimits, ...Object.values(rateLimitsByLimitId ?? {})));
  };

  const request = (method: string, params?: JsonObject, id: RequestId = ++nextId): Promise<unknown> =>
    new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      io.send({ jsonrpc: '2.0', id, method, ...(params && { params }) });
    });

  /** A thread goes on with its last model, so going back to the default means naming it. */
  const defaultModel = async (): Promise<string | null> => {
    const answer = await request('model/list', {}).catch(() => undefined);
    const list = ModelList.safeParse(answer);
    return list.data?.data.find(({ isDefault }) => isDefault)?.model ?? null;
  };

  const states = new ServerStates(turn.servers, {
    request: (method, params) => request(method, params),
    background: (work) => {
      io.background(work);
    },
    missing: (missing) => {
      output.connectors(missing);
    },
  });

  const inputOf = (words: string, files: readonly string[] = []): JsonObject[] => [
    ...(words === '' && files.length > 0 ? [] : [{ type: 'text', text: words, text_elements: [] }]),
    // Codex reads the file itself. An image it cannot read is a sentence in the prompt, not an error.
    ...files.map((path) => ({ type: 'localImage', path })),
  ];

  /** What a turn of the main thread is started with. It keeps to that until it is told otherwise. */
  const usesOf = (
    { reasoningEffort: effort, permissionMode }: AgentChoice,
    /** `chosen`: null leaves it to the thread, which has `named` then. */
    { chosen, named }: { chosen: string | null; named: string | null | undefined },
  ): JsonObject => {
    // A thread stays in its mode, too. The mode names the model and effort again.
    const mode = permissionMode === 'plan' ? 'plan' : planning ? 'default' : null;
    planning = mode === 'plan';
    return {
      ...(chosen !== null && { model: chosen }),
      ...(effort !== null && { effort }),
      ...(mode !== null &&
        named != null && {
          collaborationMode: {
            mode,
            settings: { model: named, reasoning_effort: effort, developer_instructions: null },
          },
        }),
    };
  };
  const usesOfLate = async (choice: AgentChoice) => {
    const chosen = choice.model ?? (await defaultModel());
    if (chosen !== null && chosen !== mainModel) {
      if (mainThread !== undefined) tokensOf(mainThread).changes(mainModel);
      reportModel(chosen);
    }
    return { ...approvalsOf(choice), ...usesOf(choice, { chosen, named: chosen ?? mainModel }) };
  };
  /**
   * `untrusted` asks before every command and change. The session's own machine is the sandbox. `never` also runs
   * the tools of MCP servers, whatever becomes of their rules, so there is none of it with a connector.
   */
  const approvalsOf = (choice: AgentChoice) => ({
    approvalPolicy:
      runsUnattended(choice) && turn.servers.connectors.connectors.length === 0 ? 'never' : 'untrusted',
  });

  io.background(async () => {
    await request('initialize', {
      clientInfo: { name: 'yoke-plane', title: 'Yoke Plane', version: '0.0.0' },
      // Without it Codex neither says which mode a thread is in, nor stops a command in the background.
      capabilities: { experimentalApi: true },
    });
    io.send({ jsonrpc: '2.0', method: 'initialized' });
    if (turn.hooksIn !== null) await trustHooks(request, cwd, turn.hooksIn);
    const chosen = turn.choice.model ?? (threadId === null ? null : await defaultModel());
    const settings = {
      cwd,
      // Naming a model here also takes the thread back to that model's own effort.
      ...(chosen !== null && { model: chosen }),
      ...approvalsOf(turn.choice),
      approvalsReviewer: 'user',
      sandbox: 'danger-full-access',
    };
    const opened = await (threadId === null
      ? request('thread/start', settings)
      : request('thread/resume', { threadId, excludeTurns: true, ...settings }));
    const thread = ThreadResult.parse(opened);
    mainThread = thread.thread.id;
    output.session(mainThread);
    states.opened(mainThread);
    if (thread.model !== undefined) reportModel(thread.model);
    planning = thread.collaborationMode?.mode === 'plan';
    if (compact) {
      // `turn/started` names the turn that it makes of it.
      await request('thread/compact/start', { threadId: mainThread });
      begun();
      if (subscribed) readLimits().catch(() => undefined);
      return;
    }
    const started = await request('turn/start', {
      threadId: mainThread,
      input: inputOf(text, images),
      ...usesOf(turn.choice, { chosen, named: chosen ?? thread.model }),
    });
    active = { threadId: mainThread, turnId: TurnResult.parse(started).turn.id };
    begun();
    if (subscribed) readLimits().catch(() => undefined);
  });

  const answer = (id: RequestId, call: ToolCall, respond: (verdict: Verdict) => JsonObject) => {
    io.background(async () => {
      io.send({ jsonrpc: '2.0', id, result: respond(await output.authorize(call)) });
    });
  };
  const decision = ({ allow }: Verdict) => ({ decision: allow ? 'accept' : 'decline' });

  const onRequest = (id: RequestId, method: string, params: unknown) => {
    if (method === 'mcpServer/elicitation/request') {
      const approval = McpApproval.safeParse(params);
      if (approval.success) {
        const { serverName: server, _meta: meta, threadId: thread } = approval.data;
        const index = unasked.findIndex((call) => call.server === server && call.tool === meta.tool_name);
        const [known] = index < 0 ? [] : unasked.splice(index, 1);
        const call = known ?? {
          callId: `request-${String(id)}`,
          server,
          tool: meta.tool_name,
          args: meta.tool_params,
          ...activityOf(thread),
        };
        answer(id, call, ({ allow }) => ({
          action: allow ? 'accept' : 'decline',
          content: allow ? {} : null,
          _meta: null,
        }));
      } else {
        // A form from an MCP server. Nobody can fill it in here.
        io.send({ jsonrpc: '2.0', id, result: { action: 'decline', content: null, _meta: null } });
      }
      return;
    }
    const command = CommandApproval.safeParse(params);
    if (method === 'item/commandExecution/requestApproval' && command.success) {
      const { itemId: callId, command: line, cwd: directory, threadId: thread } = command.data;
      const args = { command: shownCommand(line ?? ''), cwd: directory ?? cwd };
      answer(id, { callId, server: SERVER, tool: 'shell', args, ...activityOf(thread) }, decision);
      return;
    }
    const change = FileApproval.safeParse(params);
    if (method === 'item/fileChange/requestApproval' && change.success) {
      const callId = change.data.itemId;
      const args = { changes: changes.get(callId) ?? [] };
      answer(
        id,
        { callId, server: SERVER, tool: 'apply_patch', args, ...activityOf(change.data.threadId) },
        decision,
      );
      return;
    }
    io.send({ jsonrpc: '2.0', id, error: { code: -32601, message: `${method} is not supported` } });
  };

  const startAgent = (thread: string) => {
    const agent = agents.get(thread);
    if (!agent) return;
    const { title, model, parentId } = agent;
    const start = { id: thread, kind: 'subagent', title, detail: null, callId: null, parentId } as const;
    activities.started({ ...start, model, reports: 'progress' }, () => {
      const { turnId } = tokensOf(thread);
      if (turnId === undefined) return;
      stopped.add(thread);
      request('turn/interrupt', { threadId: thread, turnId }).catch(() => undefined);
    });
  };

  const terminate = (threadId: string, processId: string) => {
    request('thread/backgroundTerminals/terminate', { threadId, processId }).catch(() => undefined);
  };

  /** Codex only says that a command runs. It is in the background once its agent does something else. */
  const agentWentOn = (thread: string) => {
    for (const [id, command] of commands) {
      if (command.thread !== thread || activities.has(id)) continue;
      const line = shownCommand(command.item.command);
      const parentId = activityOf(thread)?.activityId ?? null;
      const start = {
        id,
        kind: 'background_command',
        title: line,
        detail: line,
        callId: id,
        parentId,
        cwd: command.item.cwd,
      } as const;
      const { processId } = command.item;
      const stop = () => {
        stopped.add(id);
        if (processId) terminate(thread, processId);
      };
      activities.started({ ...start, reports: 'progress' }, processId ? stop : undefined);
      activities.reportOutput(id, command.output.read);
    }
  };

  const commandEnded = ({ id, status, exitCode, aggregatedOutput }: Command) => {
    const command = commands.get(id);
    if (command && aggregatedOutput) command.output.set(aggregatedOutput);
    const code = exitCode ?? null;
    activities.ended(
      id,
      stopped.delete(id)
        ? { status: 'cancelled', ending: 'stopped', exitCode: null, result: null }
        : {
            status: status === 'completed' ? 'completed' : 'failed',
            ending: 'finished',
            exitCode: code,
            result: null,
          },
    );
    commands.delete(id);
  };

  /** Codex says nothing more about the commands of an agent that was stopped. */
  const endCommands = (thread: string, { keepBackground = false } = {}) => {
    for (const [id, command] of commands) {
      if (command.thread !== thread || (keepBackground && activities.has(id))) continue;
      commands.delete(id);
      const { processId } = command.item;
      if (processId) terminate(thread, processId);
      output.toolCompleted(id, { ok: false, error: 'stopped' });
      activities.ended(id, { status: 'cancelled', ending: 'stopped', exitCode: null, result: null });
    }
  };

  const agentEnded = (thread: string, { status, error }: z.infer<typeof TurnEvent>['turn']) => {
    const cancelled = stopped.delete(thread) || status === 'interrupted';
    if (cancelled) endCommands(thread);
    const result = error?.message ?? agents.get(thread)?.said ?? null;
    activities.ended(
      thread,
      cancelled
        ? { status: 'cancelled', ending: 'stopped', exitCode: null, result: null }
        : {
            status: status === 'completed' ? 'completed' : 'failed',
            ending: 'finished',
            exitCode: null,
            result,
          },
    );
  };

  const onItem = (item: Item, completed: boolean, thread: string) => {
    const main = thread === mainThread;
    if (item.type === 'reasoning') {
      agentWentOn(thread);
      return;
    }
    if (item.type === 'contextCompaction') {
      if (!main) return;
      if (!completed) {
        contextBefore = context;
        return;
      }
      io.compacted({
        trigger: compact ? 'manual' : 'auto',
        summary: null,
        tokensBefore: contextBefore,
        // It says so in between. The same as before means that it did not.
        tokensAfter: context === contextBefore ? null : context,
      });
      return;
    }
    if (item.type === 'subAgentActivity') {
      if (item.kind !== 'started' || agents.has(item.agentThreadId)) return;
      const name = item.agentPath?.split('/').at(-1)?.replaceAll('_', ' ');
      const parentId = activityOf(thread)?.activityId ?? null;
      agents.set(item.agentThreadId, {
        title: name === undefined || name === '' ? 'Subagent' : name,
        model: item.model ?? null,
        parentId,
        said: null,
      });
      startAgent(item.agentThreadId);
      return;
    }
    if (item.type === 'agentMessage' || item.type === 'plan') {
      agentWentOn(thread);
      const questions = item.type === 'agentMessage' ? (item.questions ?? []) : [];
      if (questions.length > 0) {
        // The text only repeats them.
        if (completed)
          output.questionAsked(item.id, questions.map(toQuestion), activityOf(thread)?.activityId);
        return;
      }
      if (completed && main) output.message(item.text);
      const agent = agents.get(thread);
      if (completed && agent && !main) {
        agent.said = item.text;
        output.activityMessage(thread, item.text);
      }
      return;
    }
    const call = { ...toolCall(item), ...activityOf(thread) };
    if (item.type === 'commandExecution' && !completed) {
      commands.set(item.id, { item, thread, output: new OutputBuffer(OUTPUT_CHARS) });
    }
    if (item.type === 'commandExecution' && completed) commandEnded(item);
    if (item.type === 'fileChange') changes.set(item.id, item.changes);
    if (item.type === 'mcpToolCall' && !completed) unasked.push(call);
    output.toolRequested(call);
    if (!completed) return;
    const index = unasked.findIndex(({ callId }) => callId === item.id);
    if (index >= 0) unasked.splice(index, 1);
    const result = toolResult(item);
    output.toolCompleted(item.id, result);
    if (item.type === 'mcpToolCall' && !result.ok) states.toolFailed(item.server);
  };

  const onNotification = (method: string, params: unknown) => {
    switch (method) {
      case 'item/started':
      case 'item/completed': {
        const event = ItemEvent.safeParse(params);
        if (!event.success) return;
        const { item, threadId: thread } = event.data;
        onItem(item, method === 'item/completed', thread);
        break;
      }
      case 'item/commandExecution/outputDelta': {
        const event = OutputDelta.safeParse(params);
        const command = event.success ? commands.get(event.data.itemId) : undefined;
        if (event.success) command?.output.add(event.data.delta);
        break;
      }
      case 'item/agentMessage/delta': {
        const event = Delta.safeParse(params);
        if (event.success && event.data.threadId === mainThread) output.delta(event.data.delta);
        break;
      }
      case 'thread/tokenUsage/updated': {
        const event = TokensUpdated.safeParse(params);
        if (!event.success) return;
        tokensOf(event.data.threadId).update(event.data, threadId !== null);
        if (event.data.threadId === mainThread) context = event.data.tokenUsage.last.totalTokens ?? context;
        // Which model a subagent has is not said.
        const used = [...tokens].flatMap(([thread, count]) =>
          count.usage(thread === mainThread ? mainModel : null),
        );
        // Codex does not count what compacting takes. Nothing said is better than nothing used.
        if (!compact || sumOf(used) > 0) {
          output.usage(used);
          output.usageSoFar(used);
        }
        const agent = event.data.threadId;
        if (agents.has(agent)) activities.progress(agent, { tokens: sumOf(tokensOf(agent).usage(null)) });
        break;
      }
      case 'account/rateLimits/updated': {
        const event = LimitsUpdated.safeParse(params);
        if (event.success && subscribed) output.limits(limits.add(event.data.rateLimits));
        break;
      }
      case 'turn/started': {
        const event = TurnEvent.safeParse(params);
        if (!event.success) return;
        tokensOf(event.data.threadId).turnId = event.data.turn.id;
        if (event.data.threadId === mainThread) {
          active = { threadId: mainThread, turnId: event.data.turn.id };
          working = true;
          activities.working();
        }
        // One that ended can be given something else to do.
        startAgent(event.data.threadId);
        break;
      }
      case 'model/rerouted': {
        const event = Rerouted.safeParse(params);
        if (event.success && event.data.threadId === mainThread) reportModel(event.data.toModel);
        break;
      }
      case 'turn/completed': {
        const event = TurnEvent.safeParse(params);
        if (!event.success) return;
        if (event.data.turn.status !== 'interrupted') agentWentOn(event.data.threadId);
        // Threads of subagents end their own turns.
        if (event.data.threadId !== mainThread) {
          agentEnded(event.data.threadId, event.data.turn);
          return;
        }
        const { status, error } = event.data.turn;
        working = false;
        if (pausing && status === 'interrupted') {
          pausing = false;
          // What the agent waited for was its own work. Codex would leave it running.
          endCommands(mainThread, { keepBackground: true });
          activities.answered(PAUSED);
          return;
        }
        pausing = false;
        // It does not go on by itself when a subagent or a command ends.
        if (status === 'completed') {
          const answered = () => {
            activities.answered({ ok: true });
          };
          const told = states.settle();
          if (told) io.background(() => told.then(answered));
          else answered();
        } else {
          activities.failed({
            ok: false,
            error: error?.message ?? `Codex ended the turn as ${status}`,
            ...(isLimitError(error?.codexErrorInfo) && { limit: limits.hit() }),
          });
        }
      }
    }
  };

  return {
    onMessage: (message) => {
      const { id, method, params } = message;
      const requestId = RequestId.safeParse(id);
      if (typeof method === 'string') {
        if (requestId.success) onRequest(requestId.data, method, params);
        else onNotification(method, params);
        return;
      }
      const response = Response.safeParse(message);
      if (!response.success) return;
      const { id: answered, error, result } = response.data;
      if (error) pending.get(answered)?.reject(new Error(`Codex: ${error.message}`));
      else pending.get(answered)?.resolve(result);
      pending.delete(answered);
    },
    interrupt: () => {
      // Before the turn has started there is nothing to interrupt but the process.
      if (active) request('turn/interrupt', active).catch(() => undefined);
      else io.signal('SIGTERM');
    },
    message: ({ text: words, images: files = [], choice }, taken) => {
      io.background(async () => {
        await begins;
        const input = inputOf(
          words,
          files.map(({ path }) => path),
        );
        const { threadId = mainThread, turnId } = active ?? {};
        const steered =
          working &&
          choice === undefined &&
          turnId !== undefined &&
          // Refused when it has just ended.
          (await request('turn/steer', { threadId, expectedTurnId: turnId, input }).then(
            () => true,
            () => false,
          ));
        if (!steered) {
          const uses = choice && (await usesOfLate(choice));
          await request('turn/start', { threadId, input, ...uses });
        }
        taken();
      });
    },
    close: () => {
      states.close();
    },
    // What runs in the background, Codex leaves alone by itself.
    pause: () => {
      if (!active || !working) return;
      pausing = true;
      request('turn/interrupt', active).catch(() => undefined);
    },
  };
}

const toQuestion = (
  { title, options }: { title: string; options?: string[] | null | undefined },
  index: number,
): AgentQuestion => ({
  id: String(index + 1),
  header: null,
  question: title.slice(0, 4_000),
  options: (options ?? []).slice(0, 50).map((label) => ({ label: label.slice(0, 1_000), description: null })),
  multiple: false,
});

const sumOf = (usage: readonly ModelUsage[]): number =>
  usage.reduce(
    (sum, { inputTokens, cacheReadTokens, outputTokens }) =>
      sum + inputTokens + cacheReadTokens + outputTokens,
    0,
  );

function toolCall(item: ToolItem): ToolCall {
  const callId = item.id;
  switch (item.type) {
    case 'mcpToolCall':
      return { callId, server: item.server, tool: item.tool, args: item.arguments };
    case 'commandExecution':
      return {
        callId,
        server: SERVER,
        tool: 'shell',
        args: { command: shownCommand(item.command), cwd: item.cwd },
      };
    case 'fileChange':
      return { callId, server: SERVER, tool: 'apply_patch', args: { changes: item.changes } };
    case 'webSearch':
      return { callId, server: SERVER, tool: 'web_search', args: { query: item.query ?? '' } };
  }
}

function toolResult(item: ToolItem): ToolResult {
  if (item.type === 'webSearch') return { ok: true };
  if (item.type === 'mcpToolCall') {
    const text = (item.result?.content ?? []).map(textOf).join('');
    if (item.status === 'completed') return { ok: true, text };
    // A tool that answers with an error says why in its content, and `error` stays empty.
    return { ok: false, error: (item.error?.message ?? text) || 'the tool failed' };
  }
  const text = item.type === 'commandExecution' ? (item.aggregatedOutput ?? '') : '';
  if (item.status === 'completed') return { ok: true, text };
  const exitCode = item.type === 'commandExecution' ? item.exitCode : undefined;
  const reason = typeof exitCode === 'number' ? `exit code ${String(exitCode)}` : `the tool ${item.status}`;
  return { ok: false, error: text ? `${reason}\n${text}` : reason };
}

const TextContent = z.object({ text: z.string() });
function textOf(content: unknown): string {
  const parsed = TextContent.safeParse(content);
  return parsed.success ? parsed.data.text : '';
}
