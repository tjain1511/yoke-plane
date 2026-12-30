import { z } from 'zod';
import type { ToolCall } from '../cli/turn-output.ts';
import { ANTIGRAVITY } from './permissions.ts';

export type Args = Record<string, unknown>;
const McpArgs = z.object({
  ServerName: z.string(),
  ToolName: z.string(),
  Arguments: z.record(z.string(), z.unknown()).default({}),
});

/** One tool of the CLI calls those of the connectors. */
export function toolCall(callId: string, name: string, args: Args): ToolCall & { args: Args } {
  const mcp = name === 'call_mcp_tool' ? McpArgs.safeParse(args).data : undefined;
  if (mcp) return { callId, server: mcp.ServerName, tool: mcp.ToolName, args: mcp.Arguments };
  // A few words of the model about the call, which are not a part of it.
  const { toolSummary: _summary, toolAction: _action, ...rest } = args;
  return { callId, server: ANTIGRAVITY, tool: name, args: rest };
}
