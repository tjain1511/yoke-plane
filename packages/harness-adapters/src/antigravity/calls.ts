import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { ToolCall } from '../cli/turn-output.ts';
import { TOOLS } from './connectors.ts';
import { ANTIGRAVITY } from './permissions.ts';

export type Args = Record<string, unknown>;
const McpArgs = z.object({
  ServerName: z.string(),
  ToolName: z.string(),
  Arguments: z.record(z.string(), z.unknown()).default({}),
});

export interface KnownCall extends ToolCall {
  args: Args;
  /** It is of a server, and nobody can say of which. No rule can decide about it. */
  isUnclear?: true;
}
export type ReadCall = (callId: string, name: string, args: Args) => KnownCall;

/**
 * Tells whose tool a call is of. One tool of the CLI calls those of MCP servers, but a server can have some
 * that the agent calls directly (`antigravity/alwaysLoad`), by one name made of the server's and the tool's.
 */
export const callReader =
  (home: string, servers: readonly string[]): ReadCall =>
  (callId, name, args) => {
    const mcp = name === 'call_mcp_tool' ? McpArgs.safeParse(args).data : undefined;
    if (mcp) return { callId, server: mcp.ServerName, tool: mcp.ToolName, args: mcp.Arguments };
    // A few words of the model about the call, which are not a part of it.
    const { toolSummary: _summary, toolAction: _action, ...rest } = args;
    if (!name.startsWith('mcp_')) return { callId, server: ANTIGRAVITY, tool: name, args: rest };
    const fitting = servers
      .filter((server) => name.startsWith(`mcp_${server}_`) && name.length > server.length + 5)
      .map((server) => ({ server, tool: name.slice(server.length + 5) }));
    // `a_b` with the tool `c` and `a` with the tool `b_c` have the same one.
    const existing = fitting.filter(({ server, tool }) =>
      existsSync(join(home, TOOLS, server, `${tool}.json`)),
    );
    const [found, ...others] = fitting.length > 1 ? existing : fitting;
    return found && others.length === 0
      ? { callId, ...found, args: rest }
      : { callId, server: ANTIGRAVITY, tool: name, args: rest, isUnclear: true };
  };
