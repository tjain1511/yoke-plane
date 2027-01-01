import { z } from 'zod';

export const PROTOCOL = '2025-06-18';

const Answer = z.object({
  id: z.number(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ message: z.string() }).optional(),
});
type Answer = z.infer<typeof Answer>;

export const ToolResult = z.object({
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).default([]),
  isError: z.boolean().default(false),
});

/** Whether a server answers at all, as a harness finds out when it starts. */
export async function probeServer(
  url: string,
  headers: Record<string, string> = {},
): Promise<'connected' | 'needs_sign_in' | 'failed'> {
  const clientInfo = { name: 'yoke-fake-harness', version: '1.0.0' };
  const params = { protocolVersion: PROTOCOL, capabilities: {}, clientInfo };
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params }),
      signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel();
    return response.ok ? 'connected' : response.status === 401 ? 'needs_sign_in' : 'failed';
  } catch {
    return 'failed';
  }
}

/**
 * Calls one tool of the gateway as a real harness does: initialize, then `tools/call`, over
 * Streamable HTTP. Just enough MCP for tests; errors never name the address, which holds a token.
 */
export async function callGatewayTool(
  url: string,
  { name, args }: { name: string; args: unknown },
  signal: AbortSignal,
  headers: Record<string, string> = {},
): Promise<{ ok: boolean; text: string; refused?: boolean }> {
  let status: number | undefined;
  const send = async (message: object, id?: number): Promise<Answer | undefined> => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL,
      },
      body: JSON.stringify({ jsonrpc: '2.0', ...message, ...(id !== undefined && { id }) }),
      signal,
    });
    if (!response.ok) {
      ({ status } = response);
      await response.body?.cancel();
      throw new Error(`the gateway answered with HTTP status ${String(response.status)}`);
    }
    if (id === undefined) {
      await response.body?.cancel();
      return undefined;
    }
    const answer = await readAnswer(response, id);
    if (answer.error) throw new Error(answer.error.message);
    return answer;
  };

  try {
    const clientInfo = { name: 'yoke-fake-harness', version: '1.0.0' };
    const params = { protocolVersion: PROTOCOL, capabilities: {}, clientInfo };
    await send({ method: 'initialize', params }, 1);
    await send({ method: 'notifications/initialized' });
    const answer = await send({ method: 'tools/call', params: { name, arguments: args } }, 2);
    const { content, isError } = ToolResult.parse(answer?.result);
    return { ok: !isError, text: content.map(({ text }) => text ?? '').join('\n') };
  } catch (error) {
    signal.throwIfAborted();
    const text = error instanceof Error ? error.message : 'the gateway call failed';
    return { ok: false, text, ...(status === 401 && { refused: true }) };
  }
}

async function readAnswer(response: Response, id: number): Promise<Answer> {
  if (!response.headers.get('content-type')?.includes('text/event-stream')) {
    return Answer.parse(await response.json());
  }
  let buffer = '';
  const decoder = new TextDecoder();
  const body = response.body as ReadableStream<Uint8Array> | null;
  for await (const chunk of body ?? []) {
    buffer += decoder.decode(chunk, { stream: true });
    const events = buffer.split('\n\n');
    buffer = events.pop() ?? '';
    for (const event of events) {
      const data = event
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n');
      if (data === '') continue;
      const answer = Answer.safeParse(JSON.parse(data));
      if (answer.success && answer.data.id === id) return answer.data;
    }
  }
  throw new Error('the gateway ended the call without an answer');
}
