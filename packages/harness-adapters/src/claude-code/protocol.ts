import {
  type ActivityKind,
  type AgentChoice,
  type AgentQuestion,
  type ImageMediaType,
  type LimitHit,
  type MachineServer,
  type ModelUsage,
  type PermissionMode,
  type PluginHookEvent,
} from '@yoke/contracts';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { TurnImage } from '../adapter.ts';
import { hookOutput, type PluginHooks } from '../cli/hooks.ts';
import type { JsonObject } from '../cli/json-lines.ts';
import { PAUSED, type TurnIo, type TurnProtocol } from '../cli/run-turn.ts';
import { type ConnectorState, ConnectorWatch, type ConnectorWatchOptions } from '../cli/connectors.ts';
import { plainProblem } from '../cli/machine-servers.ts';
import { readFileTail } from '../cli/file-tail.ts';
import type { ToolCall, ToolResult } from '../cli/turn-output.ts';
import {
  isEmpty,
  limitHit,
  limitWindows,
  MessageTokens,
  RateLimitInfo,
  RunningUsage,
  sumByModel,
  usageOfModels,
  usageOfTurn,
  UsageSinceLastResult,
} from './limits.ts';

const ToolUse = z.object({
  type: z.literal('tool_use'),
  id: z.string(),
  name: z.string(),
  input: z.unknown().optional(),
});
const Text = z.object({ type: z.literal('text'), text: z.string() });
const ToolResultBlock = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string(),
  content: z.union([z.string(), z.array(z.unknown())]).optional(),
  is_error: z.boolean().optional(),
});
/** Set on what a subagent says and does. */
const parent = { parent_tool_use_id: z.string().nullish(), agent_id: z.string().optional() };

/** What the messages about tasks say: subagents, and commands in the background. */
const Task = z.object({
  task_id: z.string(),
  /** One run of the task. A subagent can be started again. */
  run_id: z.string().optional(),
  tool_use_id: z.string().optional(),
  description: z.string().optional(),
  task_type: z.string().optional(),
  is_backgrounded: z.boolean().optional(),
  prompt: z.string().optional(),
  subagent_type: z.string().optional(),
  usage: z.object({ total_tokens: z.number().int().nonnegative() }).optional().catch(undefined),
  parent_task_id: z.string().nullish(),
  status: z.string().optional(),
  summary: z.string().optional(),
  patch: z.object({ status: z.string().optional(), is_backgrounded: z.boolean().optional() }).optional(),
});
type Task = z.infer<typeof Task>;
const BackgroundOutput = z.object({ backgroundTaskId: z.string(), backgroundOutputPath: z.string() });
const CommandInput = z.object({ command: z.string() });

const TokenCount = z.number().int().nonnegative().nullable().default(null).catch(null);
const CompactMetadata = z.object({
  trigger: z.enum(['manual', 'auto']).catch('auto'),
  pre_tokens: TokenCount,
  post_tokens: TokenCount,
});

const Message = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('system'),
    subtype: z.string(),
    session_id: z.string().optional(),
    model: z.string().optional(),
    /** Of `status`, when it tried to compact. */
    compact_error: z.string().optional().catch(undefined),
    /** Of `compact_boundary`. */
    compact_metadata: CompactMetadata.optional().catch(undefined),
    ...parent,
  }),
  z.object({
    type: z.literal('stream_event'),
    event: z.object({
      type: z.string(),
      delta: z.object({ type: z.string().optional(), text: z.string().optional() }).optional(),
      /** Of `message_start`. */
      message: z
        .object({ id: z.string(), model: z.string().optional(), usage: MessageTokens.optional() })
        .optional()
        .catch(undefined),
      /** Of `message_delta`: the counts of the whole message until then. */
      usage: MessageTokens.optional().catch(undefined),
    }),
    ...parent,
  }),
  z.object({
    type: z.literal('assistant'),
    message: z.object({
      id: z.string().optional(),
      content: z.array(z.unknown()),
      model: z.string().optional(),
      usage: MessageTokens.optional().catch(undefined),
    }),
    /** The text is an error message, which the result repeats. */
    is_api_error_message: z.boolean().optional(),
    ...parent,
  }),
  z.object({
    type: z.literal('user'),
    message: z.object({ content: z.union([z.string(), z.array(z.unknown())]) }),
    /** Written by the CLI: after a `compact_boundary` it is the summary. */
    isSynthetic: z.boolean().optional().catch(undefined),
    tool_use_result: z.unknown().optional(),
    ...parent,
  }),
  z.object({
    type: z.literal('control_request'),
    request_id: z.string(),
    request: z.object({
      subtype: z.string(),
      tool_name: z.string().optional(),
      tool_use_id: z.string().optional(),
      agent_id: z.string().optional(),
      input: z.unknown().optional(),
      callback_id: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal('control_response'),
    response: z.object({
      request_id: z.string(),
      subtype: z.string(),
      error: z.string().optional(),
      response: z.unknown().optional(),
    }),
  }),
  z.object({
    type: z.literal('result'),
    subtype: z.string(),
    is_error: z.boolean().optional(),
    result: z.string().optional(),
    errors: z.array(z.string()).optional(),
    permission_denials: z.array(z.object({ tool_name: z.string(), tool_use_id: z.string() })).optional(),
    usage: z.record(z.string(), z.unknown()).optional(),
    model_usage_since_last_result: UsageSinceLastResult.optional().catch(undefined),
    api_error: z.string().nullish(),
    api_error_status: z.number().nullish(),
    num_turns: z.number().optional().catch(undefined),
    /** Why it went on by itself: a task ended. */
    origin: z
      .object({ kind: z.string().optional(), runId: z.string().optional() })
      .nullish()
      .catch(undefined),
  }),
  z.object({ type: z.literal('rate_limit_event'), rate_limit_info: RateLimitInfo }),
  /** What becomes of a message that came with an ID: `queued`, `started` once the agent has it, `completed`. */
  z.object({ type: z.literal('command_lifecycle'), command_uuid: z.string(), state: z.string() }),
]);
type Message = z.infer<typeof Message>;
type Of<T extends Message['type']> = Extract<Message, { type: T }>;

/** What the CLI names as the model of messages that it wrote itself, such as errors. */
const NO_MODEL = '<synthetic>';

/** The tool with which the agent asks a person, in every permission mode. */
export const QUESTIONS = 'AskUserQuestion';
const Questions = z.object({
  questions: z
    .array(
      z.object({
        question: z.string(),
        header: z.string().nullish(),
        multiSelect: z.boolean().default(false),
        options: z
          .array(z.object({ label: z.string(), description: z.string().nullish() }))
          .max(50)
          .default([]),
      }),
    )
    .min(1)
    .max(20),
});
/** In front of the IDs of requests that change the model or the permissions. */
const CHOICE = 'yoke-choice-';
/** Asks how the MCP servers are. */
const SERVERS = 'yoke-servers';
/** The same for the connectors that it connects to itself. */
const CONNECTORS = 'yoke-connectors';
const ServerStatus = z.object({
  mcpServers: z.array(
    z.object({
      name: z.string(),
      status: z.string(),
      error: z.string().nullish(),
      tools: z.array(z.unknown()).optional(),
    }),
  ),
});
/** How long the reason for the end of a task may take after the end itself. */
const REASON_MS = 250;
const NO_ANSWER =
  'Nobody answered. Go on with what seems best to you and say what you assumed, or end your turn if you cannot go on.';

const KINDS: Record<string, ActivityKind> = {
  local_agent: 'subagent',
  local_bash: 'background_command',
};

/** Why the CLI went on without a message: something in the background ended. */
const TASK_ENDED = 'task-notification';

/** What a call that saves the plan is called. "Write" would read as a change of the project. */
const SAVE_PLAN = 'Save plan';

/** What a message of the user is made of, as in the vendor's Messages API. */
export type UserContent =
  | string
  | (
      | { type: 'text'; text: string }
      | { type: 'image'; source: { type: 'base64'; media_type: ImageMediaType; data: string } }
    )[];

/** Images go in front of the text, where the vendor advises to have them. The API takes no empty text. */
export async function contentOf(images: readonly TurnImage[] = [], text: string): Promise<UserContent> {
  if (images.length === 0) return text;
  const blocks = await Promise.all(
    images.map(async ({ path, mediaType }) => ({
      type: 'image' as const,
      source: { type: 'base64' as const, media_type: mediaType, data: await readFile(path, 'base64') },
    })),
  );
  return [...blocks, ...(text === '' ? [] : [{ type: 'text' as const, text }])];
}

export interface ClaudeCodeTurn {
  /** The message is `/compact`, which the CLI carries out itself. */
  compact?: boolean;
  hooks: PluginHooks;
  events: readonly PluginHookEvent[];
  permissionMode: PermissionMode;
  /** For the plan mode. */
  savesPlan: (call: Pick<ToolCall, 'tool' | 'args'>) => boolean;
  /** The control requests that make the process go on with another choice. */
  change: (choice: AgentChoice) => JsonObject[];
  /** The servers of the CLI's own configuration. Those that are `new` are used. */
  servers: readonly MachineServer[];
  /** What it connects to with the access of the person. */
  connectors: Pick<ConnectorWatchOptions, 'connectors' | 'renew' | 'write'>;
  /** Called once, with how they are in this turn. */
  report: (servers: MachineServer[]) => Promise<void>;
}

/** What the CLI says about a server, as people see it. */
function withStatus(server: MachineServer, { mcpServers }: z.infer<typeof ServerStatus>): MachineServer {
  const now = mcpServers.find(({ name }) => name === server.name);
  if (server.state !== 'new' || !now) return server;
  switch (now.status) {
    case 'connected':
      return { ...server, state: 'connected', tools: now.tools?.length ?? null };
    case 'needs-auth':
      return { ...server, state: 'needs_sign_in' };
    case 'pending':
      return server;
    default: {
      const problem = now.status === 'disabled' ? 'it is disabled' : plainProblem(now.error ?? '');
      return { ...server, state: 'failed', problem: problem || null };
    }
  }
}

function connectorState({
  status,
  error,
}: z.infer<typeof ServerStatus>['mcpServers'][number]): ConnectorState {
  if (status === 'connected' || status === 'pending') return { state: status };
  if (status === 'needs-auth') return { state: 'refused' };
  return { state: 'failed', problem: plainProblem(error ?? '') };
}

/** The stream-json protocol of `claude -p`, including its permission requests. */
export function connectClaudeCode(
  io: TurnIo,
  content: UserContent,
  {
    compact = false,
    hooks,
    events,
    permissionMode,
    savesPlan,
    change,
    servers,
    connectors,
    report,
  }: ClaudeCodeTurn,
): TurnProtocol {
  const { output, activities } = io;
  let mode = permissionMode;
  // It then asks us at each of these events. The hooks of settings and repositories stay as they are.
  if (events.length > 0) {
    const asked = events.map((event) => [
      event,
      [{ hookCallbackIds: [event], timeout: hooks.seconds(event) + 10 }],
    ]);
    const request = { subtype: 'initialize', hooks: Object.fromEntries(asked) as JsonObject };
    io.send({ type: 'control_request', request_id: 'yoke-initialize', request });
  }
  io.send({ type: 'user', message: { role: 'user', content } });
  /** Tasks by the call that started them. */
  const taskOf = new Map<string, string>();
  let askedAboutServers = false;
  const watch = new ConnectorWatch({
    ...connectors,
    look: () => {
      io.send({ type: 'control_request', request_id: CONNECTORS, request: { subtype: 'mcp_status' } });
    },
    reconnect: ({ name: serverName }) => {
      const request = { subtype: 'mcp_reconnect', serverName };
      io.send({ type: 'control_request', request_id: `${CONNECTORS}-${serverName}`, request });
    },
    report: (missing) => {
      output.connectors(missing);
    },
    background: (work) => {
      io.background(work);
    },
  });
  /** Once it has started them, which is before the first step. */
  const onStarted = () => {
    if (askedAboutServers) return;
    askedAboutServers = true;
    watch.start();
    if (servers.some(({ state }) => state === 'new')) {
      io.send({ type: 'control_request', request_id: SERVERS, request: { subtype: 'mcp_status' } });
    } else io.background(() => report([...servers]));
  };
  /** What was called, and by which task. */
  const calls = new Map<string, { input: unknown; server: string; activityId: string | undefined }>();
  const ofAgent = (from: { parent_tool_use_id?: string | null | undefined; agent_id?: string | undefined }) =>
    from.agent_id ?? (from.parent_tool_use_id ? taskOf.get(from.parent_tool_use_id) : undefined);
  /** Each result says what was used since the one before. */
  const usedBefore: ModelUsage[] = [];
  let mainModel: string | null = null;
  const running = new RunningUsage();
  /** `mcp__<server>__<tool>` is an MCP tool; any other name is built in. */
  const toolCall = (callId: string, name: string, args: unknown): ToolCall => {
    const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
    if (server && tool) return { callId, server, tool, args };
    const call = { callId, server: 'claude-code', tool: name, args };
    return mode === 'plan' && savesPlan(call) ? { ...call, shownAs: SAVE_PLAN } : call;
  };
  /** Whether the message of this turn has its answer. */
  let replied = false;
  /** Messages that came later, until the agent has them. */
  const late = new Map<string, () => void>();
  /** Those of them that are for the work at hand. */
  const hurried = new Set<string>();
  let pausing = false;
  let interrupting = false;
  /** It has compacted, and its next message has the summary. */
  let boundary: z.infer<typeof CompactMetadata> | undefined;
  let compacted = false;
  let compactError: string | undefined;
  const reportCompaction = (content?: string | readonly unknown[]) => {
    if (!boundary) return;
    const { trigger, pre_tokens: tokensBefore, post_tokens: tokensAfter } = boundary;
    boundary = undefined;
    compacted = true;
    const summary = content === undefined ? null : summaryIn(content);
    io.compacted({ trigger, summary, tokensBefore, tokensAfter });
  };
  /** Set when the vendor refuses a request because a limit is reached. */
  let hit: LimitHit = { window: null, minutes: null, resetsAt: null };

  const onStreamEvent = ({ event, parent_tool_use_id: parent }: Of<'stream_event'>) => {
    const { type, delta, message, usage } = event;
    if (type === 'content_block_delta' && delta?.type === 'text_delta' && !parent) {
      output.delta(delta.text ?? '');
    }
    const agent = parent ?? '';
    if (type === 'message_start' && message) running.open(agent, message.id);
    const used = type === 'message_start' ? message?.usage : type === 'message_delta' ? usage : undefined;
    if (!used) return;
    running.add({ agent }, message?.model ?? null, used);
    output.usageSoFar(running.total());
  };

  const onAssistant = (message: Of<'assistant'>) => {
    const { id, model, usage } = message.message;
    const activityId = ofAgent(message);
    if (!message.parent_tool_use_id) activities.working();
    if (id !== undefined && usage && model !== NO_MODEL) {
      running.add({ agent: message.parent_tool_use_id ?? '', id }, model ?? null, usage);
      output.usageSoFar(running.total());
    }
    // Subagents may use another one.
    if (model !== undefined && model !== NO_MODEL && !message.parent_tool_use_id) {
      mainModel = model;
      output.model(model);
    }
    if (activityId !== undefined && model !== undefined && model !== NO_MODEL) {
      activities.progress(activityId, { model });
    }
    for (const block of message.message.content) {
      const said = Text.safeParse(block);
      // Why it did not compact is the error of the turn.
      const isReason = compact && model === NO_MODEL;
      if (said.success && !message.parent_tool_use_id && !message.is_api_error_message && !isReason) {
        output.message(said.data.text);
      }
      if (said.success && activityId !== undefined) output.activityMessage(activityId, said.data.text);
      const used = ToolUse.safeParse(block);
      if (!used.success) continue;
      const { id: callId, name, input } = used.data;
      const call = toolCall(callId, name, input);
      calls.set(callId, { input, server: call.server, activityId });
      output.toolRequested({
        ...call,
        ...(activityId !== undefined && { activityId }),
      });
    }
  };

  const onControlRequest = ({ request_id, request }: Of<'control_request'>) => {
    const { subtype, tool_name, tool_use_id, agent_id: activityId, input, callback_id } = request;
    const event = events.find((one) => one === callback_id);
    if (subtype === 'hook_callback' && event) {
      io.background(async () => {
        const response = await runHooks(hooks, output, event, (input ?? {}) as JsonObject);
        io.send({ type: 'control_response', response: { subtype: 'success', request_id, response } });
      });
      return;
    }
    if (subtype !== 'can_use_tool' || tool_name === undefined) {
      const response = { subtype: 'error', request_id, error: `${subtype} is not supported` };
      io.send({ type: 'control_response', response });
      return;
    }
    const asked = tool_name === QUESTIONS ? Questions.safeParse(input) : undefined;
    if (asked?.success) {
      io.background(async () => {
        const response = await answerQuestions(output, asked.data, {
          ...toolCall(tool_use_id ?? request_id, tool_name, input),
          ...(activityId !== undefined && { activityId }),
        });
        io.send({ type: 'control_response', response: { subtype: 'success', request_id, response } });
      });
      return;
    }
    io.background(async () => {
      const verdict = await output.authorize({
        ...toolCall(tool_use_id ?? request_id, tool_name, input),
        ...(activityId !== undefined && { activityId }),
      });
      const response = verdict.allow
        ? { behavior: 'allow', updatedInput: input }
        : { behavior: 'deny', message: verdict.reason };
      io.send({ type: 'control_response', response: { subtype: 'success', request_id, response } });
    });
  };

  const onLimits = (info: RateLimitInfo) => {
    if (info.status === 'rejected') hit = limitHit(info);
    // It does not say which plan it is.
    output.limits({ plan: null, windows: limitWindows(info) });
  };

  const onResult = (result: Of<'result'>) => {
    const { model_usage_since_last_result: models } = result;
    if (models && Object.keys(models).length > 0) {
      usedBefore.push(...usageOfModels(models));
      output.usage(sumByModel(usedBefore));
    } else if (result.usage) {
      const used = usageOfTurn(result.usage, mainModel);
      // A turn that broke off can end with nothing but zeros. What was counted on the way is better.
      if (!used.every(isEmpty)) output.usage(used);
    }
    if (pausing) {
      // Whatever it says about being interrupted. What it did not wait for goes on.
      pausing = false;
      activities.answered(PAUSED);
      return;
    }
    if (result.subtype !== 'success' || result.is_error) {
      const error = result.result ?? result.errors?.join('; ') ?? '';
      const limited = result.api_error === 'usage_limit_reached' || result.api_error_status === 429;
      activities.failed({
        ok: false,
        error: error || `Claude Code failed: ${result.subtype}`,
        ...(limited && { limit: hit }),
      });
      return;
    }
    // It calls that a success, too.
    if (compact && !compacted && !replied) {
      const error = compactError ?? (result.result ?? '').replace(/^Error: /, '');
      activities.failed({ ok: false, error: error || 'Claude Code did not compact the conversation' });
      return;
    }
    // Includes tools the CLI refused by itself, without asking.
    for (const { tool_name, tool_use_id } of result.permission_denials ?? []) {
      output.refuse(toolCall(tool_use_id, tool_name, undefined), 'denied by Claude Code');
    }
    // A command was stopped after its turn. A resumed session hears of it before the message, and says
    // that it is done with that without having asked the model.
    if (result.origin?.kind === TASK_ENDED && result.num_turns === 0 && !replied) return;
    replied = true;
    if (result.origin?.runId !== undefined) activities.followedUp(result.origin.runId);
    activities.answered({ ok: true, ...(result.result && { finalText: result.result }) });
  };

  /** Tasks of the main agent that it does not wait for, and those that are commands. */
  const background = new Set<string>();
  const commands = new Set<string>();
  /** Tasks that a subagent does not wait for, with that subagent. */
  const owners = new Map<string, string>();
  /** Tasks that their agent waits for, with what to do when it no longer does. */
  const waitedFor = new Map<string, () => void>();
  /** The calls of those that the main agent waits for. */
  const awaited = new Map<string, string>();
  /** Lets the main agent go on beside what it waits for, which keeps running. */
  const release = () => {
    for (const [id, callId] of awaited) {
      const request = { subtype: 'background_tasks', tool_use_id: callId };
      io.send({ type: 'control_request', request_id: `yoke-release-${id}`, request });
    }
    awaited.clear();
  };
  const released = (id: string) => {
    awaited.delete(id);
    waitedFor.get(id)?.();
    waitedFor.delete(id);
  };
  /** What a person asked to stop. */
  const stops = new Set<string>();
  const onTask = (subtype: string, task: Task) => {
    const { task_id: id, tool_use_id: callId } = task;
    if (subtype === 'task_started') {
      activities.followedUp(id);
      if (callId !== undefined) taskOf.set(callId, id);
      const call = callId === undefined ? undefined : calls.get(callId);
      const command = CommandInput.safeParse(call?.input).data?.command;
      const kind = KINDS[task.task_type ?? ''] ?? 'other';
      const parentId = task.parent_task_id ?? call?.activityId ?? null;
      const start = {
        ...{ id, kind, title: task.description ?? command ?? 'Task', callId: callId ?? null },
        detail: (kind === 'subagent' ? task.prompt : command) ?? null,
        parentId,
        reports: 'progress' as const,
        ...(task.subagent_type !== undefined && { role: task.subagent_type }),
      };
      const begin = () => {
        if (kind === 'background_command') commands.add(id);
        activities.started(start, () => {
          stops.add(id);
          const request = { subtype: 'stop_task', task_id: id };
          io.send({ type: 'control_request', request_id: `yoke-stop-${id}`, request });
        });
      };
      const detach = () => {
        if (parentId === null) background.add(id);
        else owners.set(id, parentId);
        begin();
      };
      if (task.is_backgrounded === true) {
        detach();
        return;
      }
      // A command that an agent waits for is a call like any other that takes some seconds.
      if (kind !== 'background_command' || task.is_backgrounded === undefined) begin();
      waitedFor.set(id, detach);
      if (parentId === null && callId !== undefined) awaited.set(id, callId);
      if (hurried.size > 0) release();
      return;
    }
    if (subtype === 'task_updated' && task.patch?.is_backgrounded) released(id);
    if (subtype === 'task_notification') awaited.delete(id);
    if (!activities.has(id)) return;
    if (task.usage) activities.progress(id, { tokens: task.usage.total_tokens });
    const stopped = { status: 'cancelled', ending: 'stopped', exitCode: null, result: null } as const;
    if (subtype === 'task_updated' && task.patch?.status === 'killed') {
      if (interrupting || stops.has(id)) activities.ended(id, stopped);
      // The reason comes with the notification, if there is one.
      else {
        setTimeout(() => {
          activities.ended(id, stopped);
        }, REASON_MS).unref();
      }
    }
    if (subtype !== 'task_notification') return;
    if (task.status === 'stopped') {
      const isLimit = !stops.has(id) && (task.summary ?? '').includes('time limit');
      // The agent is told, and goes on.
      if (isLimit && background.has(id) && task.run_id !== undefined) activities.expectFollowUp(task.run_id);
      activities.ended(id, isLimit ? { ...stopped, ending: 'time_limit' } : stopped);
      return;
    }
    // The main agent hears of what it started itself, and then goes on.
    if (background.has(id) && task.run_id !== undefined) activities.expectFollowUp(task.run_id);
    // So does a subagent that is done already: it is started again.
    const owner = owners.get(id);
    if (owner !== undefined && !activities.has(owner)) activities.expectFollowUp(owner);
    const summary = task.summary ?? null;
    const isCommand = commands.has(id);
    const exitCode = isCommand ? /exit code (-?\d+)/.exec(summary ?? '')?.[1] : undefined;
    activities.ended(id, {
      status: task.status === 'failed' ? 'failed' : 'completed',
      ending: 'finished',
      exitCode: exitCode === undefined ? null : Number(exitCode),
      // Of a command it only repeats the title and the exit code.
      result: isCommand ? null : summary,
    });
  };

  return {
    onMessage: (raw: JsonObject) => {
      const parsed = Message.safeParse(raw);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === 'user' && message.isSynthetic && !message.parent_tool_use_id) {
        reportCompaction(message.message.content);
      } else if (['stream_event', 'assistant', 'result'].includes(message.type)) reportCompaction();
      switch (message.type) {
        case 'system':
          if (message.subtype.startsWith('task_')) {
            const task = Task.safeParse(raw);
            if (task.success) onTask(message.subtype, task.data);
            break;
          }
          if (message.subtype === 'compact_boundary' && !message.parent_tool_use_id) {
            boundary = message.compact_metadata ?? CompactMetadata.parse({});
          }
          if (message.subtype === 'status') compactError = message.compact_error ?? compactError;
          if (message.subtype !== 'init') break;
          activities.working();
          onStarted();
          if (message.session_id) output.session(message.session_id);
          if (message.model !== undefined) output.model(message.model);
          break;
        case 'stream_event':
          onStreamEvent(message);
          break;
        case 'assistant':
          onAssistant(message);
          break;
        case 'user':
          // The output of a command of the CLI is a text.
          for (const block of typeof message.message.content === 'string' ? [] : message.message.content) {
            const result = ToolResultBlock.safeParse(block);
            if (!result.success) continue;
            const { tool_use_id: callId, is_error: isError } = result.data;
            output.toolCompleted(callId, toolResult(result.data));
            const server = calls.get(callId)?.server;
            if (isError && server !== undefined) watch.toolFailed(server);
          }
          {
            const written = BackgroundOutput.safeParse(message.tool_use_result);
            if (!written.success) break;
            const { backgroundTaskId, backgroundOutputPath } = written.data;
            released(backgroundTaskId);
            activities.reportOutput(backgroundTaskId, readFileTail(backgroundOutputPath));
          }
          break;
        case 'control_request':
          onControlRequest(message);
          break;
        case 'rate_limit_event':
          onLimits(message.rate_limit_info);
          break;
        case 'command_lifecycle':
          if (message.state === 'queued') break;
          late.get(message.command_uuid)?.();
          late.delete(message.command_uuid);
          hurried.delete(message.command_uuid);
          break;
        case 'control_response': {
          const { request_id, subtype, error = subtype } = message.response;
          if (request_id === SERVERS) {
            const status = ServerStatus.safeParse(message.response.response).data ?? { mcpServers: [] };
            io.background(() => report(servers.map((server) => withStatus(server, status))));
          }
          if (request_id === CONNECTORS) {
            const status = ServerStatus.safeParse(message.response.response).data ?? { mcpServers: [] };
            watch.seen(new Map(status.mcpServers.map((server) => [server.name, connectorState(server)])));
          }
          // It would go on with what it may no longer do.
          if (request_id.startsWith(CHOICE) && subtype === 'error') {
            io.finish({ ok: false, error: `Claude Code did not take the new choice: ${error}` });
          }
          return;
        }
        case 'result':
          onResult(message);
      }
    },
    interrupt: () => {
      interrupting = true;
      const request = { subtype: 'interrupt' };
      io.send({ type: 'control_request', request_id: 'yoke-interrupt', request });
    },
    // Read after the running call, or at once when the agent has nothing to do. Its priority `now` would be
    // sooner, but breaks off what the model is writing and every question that is open.
    message: ({ id, text, images, choice }, taken) => {
      late.set(id, taken);
      io.background(async () => {
        const message = { role: 'user', content: await contentOf(images, text) };
        mode = choice?.permissionMode ?? mode;
        for (const [index, request] of (choice ? change(choice) : []).entries()) {
          io.send({ type: 'control_request', request_id: `${CHOICE}${id}-${String(index)}`, request });
        }
        io.send({ type: 'user', uuid: id, message });
        // Without a choice it is for the work at hand, and does not wait for a long command or a subagent.
        if (choice !== undefined) return;
        hurried.add(id);
        release();
      });
    },
    close: () => {
      watch.close();
    },
    pause: () => {
      pausing = true;
      const request = { subtype: 'interrupt', spare_background_tasks: true };
      io.send({ type: 'control_request', request_id: 'yoke-pause', request });
    },
  };
}

/** The CLI puts words for the agent around the summary: where it can read the rest, and how to go on. */
function summaryIn(content: string | readonly unknown[]): string | null {
  const text =
    typeof content === 'string'
      ? content
      : content.map((block) => Text.safeParse(block).data?.text ?? '').join('');
  const plain = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
  const [, inside = plain] = /\bSummary:\n([\s\S]*)$/.exec(plain) ?? [];
  const [summary = ''] = inside.split(
    /\n\n(?:If you need specific details from before compaction|The messages after this summary are|Continue the conversation from where it left off)/,
  );
  return summary.trim() || null;
}

/** What the tool gets for its questions. It knows them by their words, and takes several answers in one. */
async function answerQuestions(
  output: TurnIo['output'],
  input: z.infer<typeof Questions>,
  call: ToolCall,
): Promise<JsonObject> {
  const questions = input.questions.map(
    ({ question, header, multiSelect, options }, index): AgentQuestion => ({
      id: String(index + 1),
      header: header?.slice(0, 200) ?? null,
      question: question.slice(0, 4_000),
      options: options.map(({ label, description }) => ({
        label: label.slice(0, 1_000),
        description: description?.slice(0, 4_000) ?? null,
      })),
      multiple: multiSelect,
    }),
  );
  const given = await output.ask(call, questions);
  if (given === undefined) return { behavior: 'deny', message: NO_ANSWER };
  const answers = input.questions.flatMap(({ question }, index) => {
    const answer = given[String(index + 1)] ?? [];
    return [[question, answer.length === 0 ? '(no answer)' : answer.join(', ')] as const];
  });
  return {
    behavior: 'allow',
    updatedInput: { ...(call.args as JsonObject), answers: Object.fromEntries(answers) },
  };
}

/** What the matchers of an event are for. */
const SUBJECTS: Partial<Record<PluginHookEvent, string>> = {
  PreToolUse: 'tool_name',
  PostToolUse: 'tool_name',
  PostToolUseFailure: 'tool_name',
  PreCompact: 'trigger',
  PostCompact: 'trigger',
  SubagentStart: 'agent_type',
  SubagentStop: 'agent_type',
};

async function runHooks(
  hooks: PluginHooks,
  output: TurnIo['output'],
  event: PluginHookEvent,
  input: JsonObject,
): Promise<JsonObject> {
  const subject = input[SUBJECTS[event] ?? ''];
  const subjects = typeof subject === 'string' ? [subject] : [];
  const answer =
    event === 'Stop' || event === 'SubagentStop'
      ? await hooks.ended(event, input, subjects)
      : await hooks.run(event, input, subjects);
  const callId = input['tool_use_id'];
  if (event === 'PreToolUse' && answer.ask !== undefined && typeof callId === 'string')
    output.askAbout(callId);
  return hookOutput(event, answer);
}

function toolResult({ content, is_error }: z.infer<typeof ToolResultBlock>): ToolResult {
  const text =
    typeof content === 'string'
      ? content
      : (content ?? [])
          .map((block) => Text.safeParse(block))
          .map((block) => (block.success ? block.data.text : ''))
          .join('');
  return is_error ? { ok: false, error: text || 'the tool failed' } : { ok: true, text };
}
