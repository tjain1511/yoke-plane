import type { PluginHookEvent } from '@yoke/contracts';
import { z } from 'zod';
import type { TurnContext } from '../adapter.ts';
import { relayCommand } from '../cli/hook-relay.ts';
import { hookOutput, type PluginHooks } from '../cli/hooks.ts';
import type { JsonObject } from '../cli/json-lines.ts';
import { nativeEvents, pluginServers, writeAgents } from '../cli/plugins.ts';
import { CONNECTOR_CALL_LIMIT_SECONDS } from '../cli/timeouts.ts';

const KIND = 'codex';

/** The first two are run by the platform, before the message. */
export const HOOK_EVENTS: readonly PluginHookEvent[] = [
  ...(['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PreCompact'] as const),
  ...(['PostCompact', 'SubagentStart', 'SubagentStop', 'Stop'] as const),
];
const isKnown = (event: string): event is PluginHookEvent =>
  (HOOK_EVENTS as readonly string[]).includes(event);
/** Longer than any hook of a plugin can take, which has a limit of its own. */
const RELAY_SECONDS = 3_700;

/** The events for which Codex has to ask us. */
export const codexEvents = (turn: Pick<TurnContext, 'plugins'>): PluginHookEvent[] =>
  nativeEvents(turn).filter(isKnown);

/** The part of the configuration about plugins, in TOML. Strings are written as JSON, which is the same there. */
export function pluginConfig(turn: TurnContext, home: string): string[] {
  const hooks = codexEvents(turn).flatMap((event) => [
    ...[`[[hooks.${event}]]`, `[[hooks.${event}.hooks]]`, 'type = "command"'],
    `command = ${JSON.stringify(relayCommand(home, event))}`,
    `timeout = ${String(RELAY_SECONDS)}`,
  ]);
  // Codex gives a server only a few variables of its own, unless it is told their names.
  const names = [...new Set([...Object.keys(turn.env ?? {}), ...Object.keys(turn.secretEnv)])];
  const servers = pluginServers(turn, KIND).flatMap(({ key, command, args }) => [
    ...[`[mcp_servers.${key}]`, `command = ${JSON.stringify(command)}`, `args = ${JSON.stringify(args)}`],
    ...[`env_vars = ${JSON.stringify(names)}`, 'default_tools_approval_mode = "prompt"'],
    `tool_timeout_sec = ${String(CONNECTOR_CALL_LIMIT_SECONDS)}`,
  ]);
  return [...hooks, ...servers];
}

export const writeCodexAgents = (turn: TurnContext): Promise<void> =>
  writeAgents(turn, {
    ...{ kind: KIND, directory: '.codex/agents', extension: '.toml' },
    render: ({ fullName, description, instructions }) =>
      [
        `name = ${JSON.stringify(fullName)}`,
        `description = ${JSON.stringify(description)}`,
        `developer_instructions = ${JSON.stringify(instructions)}`,
        '',
      ].join('\n'),
  });

/** What the matchers of an event are for. */
const SUBJECTS: Partial<Record<PluginHookEvent, string>> = {
  ...{ PreToolUse: 'tool_name', PostToolUse: 'tool_name', PreCompact: 'trigger', PostCompact: 'trigger' },
  ...{ SubagentStart: 'agent_type', SubagentStop: 'agent_type' },
};

export async function relayCodexHook(
  event: string,
  input: JsonObject,
  hooks: PluginHooks,
): Promise<JsonObject> {
  if (!isKnown(event)) return {};
  const subject = input[SUBJECTS[event] ?? ''];
  // Its one tool for changes has the names of the two that plugins know.
  const subjects =
    typeof subject !== 'string' ? [] : subject === 'apply_patch' ? [subject, 'Edit', 'Write'] : [subject];
  if (event === 'Stop' || event === 'SubagentStop') {
    return hookOutput(event, await hooks.ended(event, input, subjects));
  }
  const answer = await hooks.run(event, input, subjects);
  if (event === 'PostCompact') await hooks.compacted();
  // No hook can have it ask a person, and to go on without would be against what the plugin wants.
  const block =
    answer.block ??
    (answer.ask === undefined ? undefined : `A person has to do this themselves: ${answer.ask}`);
  return hookOutput(event, { context: answer.context, ...(block !== undefined && { block }) });
}

const HookList = z.object({
  data: z.array(
    z.object({
      hooks: z.array(
        z.object({
          key: z.string(),
          source: z.string(),
          command: z.string().nullish(),
          currentHash: z.string(),
        }),
      ),
    }),
  ),
});

/**
 * Codex runs no hook that nobody has trusted. Trusts those that this turn wrote, and leaves those of the
 * repository as they are.
 */
export async function trustHooks(
  request: (method: string, params: JsonObject) => Promise<unknown>,
  cwd: string,
  home: string,
): Promise<void> {
  const listed = HookList.parse(await request('hooks/list', { cwds: [cwd] }));
  const ours = listed.data
    .flatMap(({ hooks }) => hooks)
    .filter(({ source, command }) => source === 'user' && command?.includes(home));
  await request('config/batchWrite', {
    edits: [
      {
        keyPath: 'hooks.state',
        value: Object.fromEntries(ours.map(({ key, currentHash }) => [key, { trusted_hash: currentHash }])),
        mergeStrategy: 'upsert',
      },
    ],
    reloadUserConfig: true,
  });
}
