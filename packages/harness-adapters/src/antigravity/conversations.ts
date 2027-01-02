import type { ModelUsage } from '@yoke/contracts';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { type OutputReader, readFileTail } from '../cli/file-tail.ts';
import { parseObject } from '../cli/json-lines.ts';
import type { TurnIo } from '../cli/run-turn.ts';
import type { ActivityEnd } from '../cli/running-activities.ts';
import type { ToolCall } from '../cli/turn-output.ts';
import type { Args, ReadCall } from './calls.ts';
import { BRAIN, commandResult, savedResult, textArg } from './results.ts';

const LINE_END = 0x0a;
/** Of its own files, by the ID of a conversation. */
const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const CREATED = new RegExp(`"conversationId":\\s*"(${ID})"`, 'g');
const IDLE = new RegExp(`Subagent (${ID}) has gone idle\\b`);
const TASK_ENDED = new RegExp(
  `Task id "(${ID})/task-(\\d+)" finished with result:\\n([\\s\\S]*?)` +
    '(?:\\nLog: .*)?(?:\\n</SYSTEM_MESSAGE>\\s*)?$',
);
/** The step with which a conversation goes on after the CLI compacted it. */
const CHECKPOINT = 'CHECKPOINT';
const RUNS_ON = 'Tool is running as a background task';

const Tokens = z.number().int().min(0).default(0);
const Line = z.object({
  step_index: z.number().int(),
  source: z.string().default(''),
  type: z.string().default(''),
  status: z.string().default(''),
  content: z.string().default(''),
  error: z.string().default(''),
  exit_code: z.number().int().nullable().default(null),
  model: z.string().min(1).nullable().default(null),
  input_tokens: Tokens,
  cache_read_tokens: Tokens,
  output_tokens: Tokens,
  tool_calls: z
    .array(z.object({ name: z.string(), args: z.record(z.string(), z.unknown()).default({}) }))
    .default([]),
});
type Line = z.infer<typeof Line>;

/** What the CLI writes down about one conversation, one line for each step, as they are done. */
class Transcript {
  readonly #path: string;
  #position = 0;

  constructor(home: string, id: string) {
    this.#path = join(home, BRAIN, id, '.system_generated/logs/transcript.jsonl');
  }

  /** What was added since. Nothing when it cannot be read. */
  read(): Line[] {
    let file: number | undefined;
    try {
      file = openSync(this.#path, 'r');
      const buffer = Buffer.alloc(Math.max(0, fstatSync(file).size - this.#position));
      const added = buffer.subarray(0, readSync(file, buffer, 0, buffer.length, this.#position));
      // The last line may still be written.
      const complete = added.subarray(0, added.lastIndexOf(LINE_END) + 1);
      this.#position += complete.length;
      return complete
        .toString('utf8')
        .split('\n')
        .flatMap((text) => Line.safeParse(parseObject(text)).data ?? []);
    } catch {
      return [];
    } finally {
      if (file !== undefined) closeSync(file);
    }
  }
}

interface Call extends ToolCall {
  args: Args;
  /** Whether the protocol asked about it, and whether it was told of. */
  asked: boolean;
  told: boolean;
  done: boolean;
}

interface Conversation {
  id: string;
  transcript: Transcript;
  /** By the step that has their result. */
  calls: Map<number, Call>;
  /** What it said last. */
  said: string | null;
  /** It said something and called nothing. */
  idle: boolean;
  title: string;
  /** What kind of agent it is. */
  role: string | null;
  /** What it used until now. */
  tokens: number;
  detail: string | null;
  callId: string | null;
  parentId: string | null;
}

/** Something that goes on while the agent does something else. */
export interface BackgroundTask {
  args: Args;
  tool: string;
  output: OutputReader;
}

export interface ConversationsIo extends Pick<TurnIo, 'output' | 'findCommand'> {
  readCall: ReadCall;
  activities: Pick<TurnIo['activities'], 'has' | 'started' | 'reportOutput' | 'progress'>;
  ended(id: string, end: ActivityEnd): void;
  /** The same, when the CLI tells no agent about it. */
  endedUnheard(id: string, end: ActivityEnd): void;
  /** The CLI replaced the older part of the main conversation by this. */
  compacted(summary: string | null): void;
  /** Stops one subagent. The main agent does not hear of it. */
  stopAgent(id: string): void;
}

export const nothingUsed = (model: string | null): ModelUsage => ({
  model,
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  unreported: ['cacheWriteTokens'],
  outputTokens: 0,
  reasoningTokens: 0,
  reportedCostMicros: null,
});

/** Adds up what was used, by model. */
export function byModel(parts: readonly ModelUsage[]): ModelUsage[] {
  const sums = new Map<string | null, ModelUsage>();
  for (const part of parts) {
    const sum = sums.get(part.model) ?? nothingUsed(part.model);
    sums.set(part.model, {
      ...sum,
      inputTokens: sum.inputTokens + part.inputTokens,
      cacheReadTokens: sum.cacheReadTokens + part.cacheReadTokens,
      outputTokens: sum.outputTokens + part.outputTokens,
      reasoningTokens: sum.reasoningTokens + part.reasoningTokens,
    });
  }
  return [...sums.values()];
}

/**
 * What the CLI's own records say beyond its protocol: which model answered, what subagents do and use, and
 * what runs in the background. It is not a documented interface: a turn also works without it (ADR 0034).
 */
export class Conversations {
  readonly #home: string;
  readonly #io: ConversationsIo;
  readonly #all = new Map<string, Conversation>();
  /** The calls of the main agent that start subagents, in their order. */
  readonly #starts: string[] = [];
  /** Calls of subagents that the protocol told about first. */
  readonly #early = new Map<string, { callId: string; tool: string }[]>();
  readonly #used: ModelUsage[] = [];
  #main: Conversation | undefined;
  /** Which models gave the answers of the main agent in this turn, in their order. */
  readonly models: (string | null)[] = [];
  /** What the main agent left in the background, until somebody takes it. */
  readonly tasks: BackgroundTask[] = [];
  /** The main agent said something and called nothing: it is done, unless something wakes it. */
  idle = false;

  constructor(home: string, io: ConversationsIo) {
    this.#home = home;
    this.#io = io;
  }

  /** `known`: it goes on, and what it has until now is not about this turn. */
  open(id: string, known: boolean): void {
    this.#main = this.#add(id, null);
    if (known) this.#main.transcript.read();
  }

  /** By subagents. */
  get used(): readonly ModelUsage[] {
    return this.#used;
  }

  startsAgent(callId: string): void {
    this.#starts.push(callId);
  }

  /** The ID of a call of a subagent, which the protocol names in its own way when it asks about it. */
  callOf(agent: string, askedId: string, asked: ToolCall & { args: Args }): string {
    this.scan();
    const open = [...(this.#all.get(agent)?.calls.values() ?? [])].filter(
      (call) => !call.asked && !call.done && call.tool === asked.tool,
    );
    const call = open.find(({ args }) => args['CommandLine'] === asked.args['CommandLine']) ?? open[0];
    if (call) {
      call.asked = true;
      return call.callId;
    }
    this.#early.set(agent, [...(this.#early.get(agent) ?? []), { callId: askedId, tool: asked.tool }]);
    return askedId;
  }

  /** Reads what is new. */
  scan(): void {
    // Subagents that are found on the way are read too.
    for (const conversation of this.#all.values()) {
      for (const line of conversation.transcript.read()) this.#take(conversation, line);
    }
  }

  /**
   * The CLI ends its turn only once they are done, or wait for a command of their own, which wakes them. In case
   * the record does not say so.
   */
  endAgents(): void {
    for (const conversation of this.#all.values()) {
      if (conversation !== this.#main && !this.#hasCommand(conversation)) this.#agentEnded(conversation.id);
    }
  }

  #hasCommand({ calls }: Conversation): boolean {
    return [...calls.values()].some(({ callId }) => this.#io.activities.has(callId));
  }

  #add(id: string, parent: Conversation | null, start?: Call, callId: string | null = null): Conversation {
    const conversation: Conversation = {
      id,
      transcript: new Transcript(this.#home, id),
      calls: new Map(),
      said: null,
      callId,
      title: textArg(start?.args ?? {}, 'Role') ?? 'Subagent',
      role: textArg(start?.args ?? {}, 'TypeName') ?? null,
      tokens: 0,
      idle: false,
      detail: textArg(start?.args ?? {}, 'Prompt') ?? null,
      parentId: parent === null || parent === this.#main ? null : parent.id,
    };
    // It becomes a part of a path.
    if (/^[\w-]+$/.test(id)) this.#all.set(id, conversation);
    return conversation;
  }

  #take(conversation: Conversation, line: Line): void {
    const main = conversation === this.#main;
    if (main) this.idle = false;
    if (line.type === CHECKPOINT) {
      if (!main) return;
      // The model was asked for it, and that is counted with its answers.
      this.models.push(null);
      this.#io.compacted(summaryIn(line.content));
      return;
    }
    if (line.source === 'SYSTEM') this.#onNews(line.content);
    if (line.source !== 'MODEL') return;
    if (line.type === 'PLANNER_RESPONSE') this.#onAnswer(conversation, line, main);
    else this.#onResult(conversation, line, main);
  }

  #onAnswer(conversation: Conversation, line: Line, main: boolean): void {
    line.tool_calls.forEach(({ name, args }, index) => {
      const step = line.step_index + 1 + index;
      const call = this.#io.readCall(`${conversation.id}/${String(step)}`, name, unquoted(args));
      conversation.calls.set(step, { ...call, asked: false, told: false, done: false });
    });
    if (main) {
      this.models.push(line.model);
      this.idle = line.tool_calls.length === 0;
      return;
    }
    conversation.idle = line.tool_calls.length === 0;
    // One that was done can be given something else to do.
    this.#startAgent(conversation);
    this.#used.push({
      ...nothingUsed(line.model),
      inputTokens: line.input_tokens,
      cacheReadTokens: line.cache_read_tokens,
      outputTokens: line.output_tokens,
    });
    conversation.tokens += line.input_tokens + line.cache_read_tokens + line.output_tokens;
    this.#io.activities.progress(conversation.id, {
      tokens: conversation.tokens,
      ...(line.model !== null && { model: line.model }),
    });
    const said = line.content.trim();
    if (said !== '') {
      conversation.said = said;
      this.#io.output.activityMessage(conversation.id, said);
    }
    const early = this.#early.get(conversation.id) ?? [];
    for (const call of conversation.calls.values()) {
      if (call.told) continue;
      call.told = true;
      const index = early.findIndex(({ tool }) => tool === call.tool);
      const [known] = index < 0 ? [] : early.splice(index, 1);
      if (known) {
        call.callId = known.callId;
        call.asked = true;
      }
      const { callId, server, tool, args } = call;
      // Told already when it was asked about.
      this.#io.output.toolRequested({ callId, server, tool, args, activityId: conversation.id });
    }
  }

  #onResult(conversation: Conversation, line: Line, main: boolean): void {
    const { step_index: step, content, status } = line;
    const call = conversation.calls.get(step);
    if (!call) return;
    if (call.tool === 'invoke_subagent' && status === 'DONE') {
      for (const [, id = ''] of content.matchAll(CREATED)) {
        if (this.#all.has(id)) continue;
        this.#startAgent(this.#add(id, conversation, call, main ? (this.#starts.shift() ?? null) : null));
      }
    }
    if (content.includes(RUNS_ON)) {
      const log = join(
        this.#home,
        BRAIN,
        conversation.id,
        `.system_generated/tasks/task-${String(step)}.log`,
      );
      const task = {
        args: call.args,
        tool: call.tool,
        output: (bytes: number) => {
          const { text, bytes: size } = readFileTail(log)(bytes);
          return { text: text.replaceAll('\r\n', '\n'), bytes: size };
        },
      };
      if (main) this.tasks.push(task);
      else this.#startCommand(conversation, call, task);
      return;
    }
    // The protocol tells about those of the main agent.
    if (!main) this.#complete(call, line.error || withoutTimes(content), line);
  }

  #complete(call: Call, text: string, { status, exit_code: code }: Pick<Line, 'status' | 'exit_code'>) {
    call.done = true;
    const failed = status === 'ERROR' || status === 'CANCELED';
    this.#io.output.toolCompleted(
      call.callId,
      failed
        ? { ok: false, error: text || 'the tool failed' }
        : call.tool === 'run_command'
          ? commandResult(text, code).result
          : { ok: true, text: savedResult(text, this.#home) },
    );
  }

  #startCommand(conversation: Conversation, call: Call, { output }: BackgroundTask): void {
    const { id: parentId } = conversation;
    const { callId: id } = call;
    const line = textArg(call.args, 'CommandLine');
    const title = line ?? call.tool;
    const end = line === undefined ? undefined : this.#io.findCommand(line);
    this.#io.activities.started(
      { id, kind: 'background_command', title, detail: title, callId: id, parentId, reports: 'progress' },
      end &&
        (() => {
          end();
          this.#commandStopped(conversation, call);
        }),
    );
    this.#io.activities.reportOutput(id, output);
  }

  /**
   * The CLI tells nobody that a person ended a command of a subagent. One that waits for it would do so for ever,
   * so it ends too. It was not done: what it said last is that it waits.
   */
  #commandStopped(conversation: Conversation, call: Call): void {
    this.#endUnheard(call);
    const { id, idle } = conversation;
    if (!idle || this.#hasCommand(conversation) || !this.#io.activities.has(id)) return;
    this.#io.endedUnheard(id, commandEnd(null, true));
  }

  /** A subagent was stopped. The CLI ends its commands with it, and tells nobody of them either. */
  agentStopped(id: string): void {
    for (const call of this.#all.get(id)?.calls.values() ?? []) {
      if (this.#io.activities.has(call.callId)) this.#endUnheard(call);
    }
    this.#io.endedUnheard(id, commandEnd(null, true));
  }

  #endUnheard(call: Call): void {
    this.#complete(call, 'the command was ended', { status: 'CANCELED', exit_code: null });
    this.#io.endedUnheard(call.callId, commandEnd(null, true));
  }

  /** What the CLI tells an agent: that one of its subagents or commands is done. */
  #onNews(content: string): void {
    const [, agent] = IDLE.exec(content) ?? [];
    if (agent !== undefined) this.#agentEnded(agent);
    const task = endedTask(content);
    const conversation = this.#all.get(task?.agent ?? '');
    const call = task && conversation?.calls.get(task.step);
    if (!call || call.done || conversation === this.#main) return;
    const { exitCode } = commandResult(task.result);
    this.#complete(call, task.result, { status: 'DONE', exit_code: exitCode });
    this.#io.ended(call.callId, commandEnd(exitCode, false));
  }

  #startAgent({ id, title, role, detail, callId, parentId }: Conversation): void {
    if (this.#io.activities.has(id)) return;
    const start = { id, kind: 'subagent', title, role, detail, callId, parentId } as const;
    this.#io.activities.started({ ...start, reports: 'progress', takesMessages: true }, () => {
      this.#io.stopAgent(id);
    });
  }

  #agentEnded(id: string): void {
    const conversation = this.#all.get(id);
    if (!conversation) return;
    // Its last words can be written after the news of its end.
    for (const line of conversation.transcript.read()) this.#take(conversation, line);
    if (!this.#io.activities.has(id)) return;
    const { said: result } = conversation;
    this.#io.ended(id, { status: 'completed', ending: 'finished', exitCode: null, result });
  }
}

/** Without what the CLI adds for the agent: how to go on, what the person asked for, and where its records are. */
function summaryIn(content: string): string | null {
  const [, after = content] = /^# User Requests\n([\s\S]*)$/m.exec(content) ?? [];
  const [, summary = after] = /^([\s\S]*)^# Conversation Logs$/m.exec(after) ?? [];
  return summary.trim() || null;
}

/** What a message of the CLI says about a command that ended, without the words around its output. */
export function endedTask(content: string): { agent: string; step: number; result: string } | undefined {
  const [, agent, step, result = ''] = TASK_ENDED.exec(content) ?? [];
  return agent === undefined ? undefined : { agent, step: Number(step), result };
}

/** How a command in the background ended. */
export const commandEnd = (exitCode: number | null, stopped: boolean): ActivityEnd =>
  stopped
    ? { status: 'cancelled', ending: 'stopped', exitCode: null, result: null }
    : {
        status: exitCode === null || exitCode === 0 ? 'completed' : 'failed',
        ending: 'finished',
        exitCode,
        result: null,
      };

/** The record has each argument as JSON inside a string. */
const unquoted = (args: Args): Args =>
  Object.fromEntries(
    Object.entries(args).map(([name, value]) => {
      if (typeof value !== 'string') return [name, value];
      try {
        return [name, JSON.parse(value) as unknown];
      } catch {
        return [name, value];
      }
    }),
  );

const withoutTimes = (content: string): string => content.replace(/^(?:(?:Created|Completed) At: .*\n)+/, '');
