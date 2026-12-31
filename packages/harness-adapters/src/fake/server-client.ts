import { spawn } from 'node:child_process';
import type { StartedServer } from '../cli/plugins.ts';
import { readJsonLines } from '../cli/json-lines.ts';
import { PROTOCOL, ToolResult } from './gateway-client.ts';

/** Calls one tool of an MCP server of a plugin as a real harness does: starts it, and talks over its pipes. */
export async function callServerTool(
  { command, args: words }: StartedServer,
  { name, args }: { name: string; args: unknown },
  { cwd, env, signal }: { cwd: string; env: Record<string, string>; signal: AbortSignal },
): Promise<{ ok: boolean; text: string }> {
  const child = spawn(command, words, { cwd, env, signal, stdio: ['pipe', 'pipe', 'pipe'] });
  let errors = '';
  let problem: Error | undefined;
  child.on('error', (error) => {
    problem = error;
  });
  child.stdin.on('error', () => undefined);
  child.stderr.setEncoding('utf8').on('data', (text: string) => {
    errors = (errors + text).slice(-1_000);
  });
  const send = (message: object) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };
  const clientInfo = { name: 'yoke-fake-harness', version: '1.0.0' };
  const params = { protocolVersion: PROTOCOL, capabilities: {}, clientInfo };
  send({ id: 1, method: 'initialize', params });
  try {
    for await (const { id, result, error } of readJsonLines(child.stdout)) {
      if (id === 1) {
        send({ method: 'notifications/initialized' });
        send({ id: 2, method: 'tools/call', params: { name, arguments: args } });
      }
      if (id !== 2) continue;
      if (error !== undefined) return { ok: false, text: JSON.stringify(error) };
      const { content, isError } = ToolResult.parse(result);
      return { ok: !isError, text: content.map(({ text }) => text ?? '').join('\n') };
    }
    signal.throwIfAborted();
    return { ok: false, text: problem?.message ?? `the server ended without an answer: ${errors.trim()}` };
  } finally {
    child.kill();
  }
}
