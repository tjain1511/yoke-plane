import { randomBytes } from 'node:crypto';
import type { PluginHookEvent } from '@yoke/contracts';
import type { TurnContext } from '../adapter.ts';
import { relayCommand } from '../cli/hook-relay.ts';
import type { PluginHooks } from '../cli/hooks.ts';
import type { JsonObject } from '../cli/json-lines.ts';
import { nativeEvents, writeAgents } from '../cli/plugins.ts';
import type { ToolCall, Verdict } from '../cli/turn-output.ts';
import type { ReadCall } from './calls.ts';
import { ANTIGRAVITY } from './permissions.ts';

/** The first two are run by the platform, before the message. */
export const HOOK_EVENTS: readonly PluginHookEvent[] = [
  ...(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'] as const),
];
/** Longer than any hook of a plugin can take, which has a limit of its own. */
const RELAY_SECONDS = 3_700;

export const antigravityEvents = (turn: Pick<TurnContext, 'plugins'>): PluginHookEvent[] =>
  nativeEvents(turn).filter((event) => HOOK_EVENTS.includes(event));

/**
 * The hooks that ask us. The one before a tool is always there: a refusal as its answer is a tool that failed,
 * while a refusal of the question that the CLI asks ends the prompt, or the subagent. A repository can have a group of the same name, whose hooks would then run too, so
 * nobody can know the name before the turn.
 */
export function hookGroup(turn: TurnContext, home: string): Record<string, object> {
  const events = new Set<PluginHookEvent>(['PreToolUse', ...antigravityEvents(turn)]);
  const group = [...events].map((event) => {
    const hook = { type: 'command', command: relayCommand(home, event), timeout: RELAY_SECONDS };
    return [event, event === 'Stop' ? [hook] : [{ matcher: '', hooks: [hook] }]];
  });
  return { [`yoke-${randomBytes(8).toString('hex')}`]: Object.fromEntries(group) as object };
}

/** Its own names for tools are not known to the CLI, which then may wait forever: an agent gets all tools. */
export const writeAntigravityAgents = (turn: TurnContext): Promise<void> =>
  writeAgents(turn, {
    ...{ kind: ANTIGRAVITY, directory: '.gemini/config/agents', extension: '.md' },
    render: ({ fullName, description, instructions }) =>
      [
        '---',
        `name: ${fullName}`,
        `description: ${JSON.stringify(description)}`,
        // Only for the agent to call, and it asks about commands like that one.
        'mainAgent: false',
        'commandExecutionPolicy: off',
        '---',
        '',
        instructions,
        '',
      ].join('\n'),
  });

/** Its tools as plugins know them: the name, and the arguments that hooks look at. */
const TOOLS: Record<string, { name: string; input: (args: JsonObject) => JsonObject }> = {
  run_command: { name: 'Bash', input: ({ CommandLine }) => ({ command: CommandLine }) },
  read_file: { name: 'Read', input: ({ Path }) => ({ file_path: Path }) },
  write_file: { name: 'Write', input: ({ Path, Content }) => ({ file_path: Path, content: Content }) },
  edit_file: {
    name: 'Edit',
    input: ({ Path, Target, Replacement }) => ({
      ...{ file_path: Path, old_string: Target, new_string: Replacement },
    }),
  },
  search_web: { name: 'WebSearch', input: ({ query }) => ({ query }) },
  read_url: { name: 'WebFetch', input: ({ Url }) => ({ url: Url }) },
  invoke_subagent: { name: 'Task', input: (args) => args },
};

/** A call as Claude Code would tell a hook of it. */
function shownCall({ server, tool, args }: ToolCall): { name: string; input: unknown; subjects: string[] } {
  if (server !== ANTIGRAVITY) {
    const name = `mcp__${server}__${tool}`;
    return { name, input: args, subjects: [name] };
  }
  const known = TOOLS[tool];
  if (!known) return { name: tool, input: args, subjects: [tool] };
  return { name: known.name, input: known.input(args as JsonObject), subjects: [known.name, tool] };
}

const objectOf = (value: unknown): JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonObject) : {};

/** Translates between what the CLI says and what hooks of plugins expect. */
export const relayAntigravityHook = async (
  event: string,
  input: JsonObject,
  hooks: PluginHooks,
  authorize: (input: JsonObject) => Promise<Verdict>,
  readCall: ReadCall,
): Promise<JsonObject> => {
  if (event === 'Stop') {
    const { block } = await hooks.ended('Stop', {});
    return block === undefined ? {} : { decision: 'continue', reason: block };
  }
  if (event !== 'PreToolUse' && event !== 'PostToolUse') return {};
  const { id, name, args } = objectOf(input['toolCall']);
  const call = shownCall(readCall(String(id), String(name), objectOf(args)));
  const fields = { tool_name: call.name, tool_input: call.input, tool_use_id: id };
  if (event === 'PreToolUse') {
    const { block, ask } = await hooks.run('PreToolUse', fields, call.subjects);
    if (block !== undefined) return { decision: 'deny', reason: block };
    // Its question goes through the rules of the session like any other, which could answer it.
    if (ask !== undefined) return { decision: 'deny', reason: `A person has to do this themselves: ${ask}` };
    const verdict = await authorize(input);
    return verdict.allow ? { decision: 'allow' } : { decision: 'deny', reason: verdict.reason };
  }
  const { result, error } = input;
  const text = typeof result === 'string' ? result : '';
  const answer = await hooks.run(
    'PostToolUse',
    { ...fields, tool_response: typeof error === 'string' && error !== '' ? { error } : text },
    call.subjects,
  );
  const added = [...answer.context, ...(answer.block === undefined ? [] : [answer.block])];
  // The only way to tell the agent something here. What the tool said stays in front.
  return added.length === 0 ? {} : { overwriteResult: [text, ...added].join('\n\n') };
};
