import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { callGatewayTool } from './gateway-client.ts';

let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

type Answer = { status: number; type?: string; body?: string } | 'hang';
/** A gateway that answers `tools/call` in the given way, and the methods it was asked for. */
async function gateway(answer: (id: number) => Answer) {
  const methods: string[] = [];
  const read = async (request: IncomingMessage) => {
    let text = '';
    for await (const chunk of request) text += String(chunk);
    return JSON.parse(text) as { id?: number; method: string };
  };
  server = createServer((request, response) => {
    void read(request).then(({ id, method }) => {
      methods.push(method);
      const json = { status: 200, type: 'application/json' };
      const reply: Answer =
        id === undefined
          ? { status: 202 }
          : method === 'tools/call'
            ? answer(id)
            : { ...json, body: JSON.stringify({ jsonrpc: '2.0', id, result: {} }) };
      if (reply === 'hang') return;
      response.writeHead(reply.status, { 'content-type': reply.type ?? 'text/plain' }).end(reply.body);
    });
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server?.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}/mcp?token=synthetic-token`, methods };
}
const call = (url: string, signal = AbortSignal.timeout(5_000)) =>
  callGatewayTool(url, { name: 'a__b', args: {} }, signal);
const event = (message: object) => `event: message\ndata: ${JSON.stringify(message)}\n\n`;

it('finds the answer in a stream with keepalives and progress', async () => {
  const { url, methods } = await gateway((id) => ({
    status: 200,
    type: 'text/event-stream',
    body: `: keepalive\n\n${event({ method: 'notifications/progress', params: {} })}${event({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: 'done' }] },
    })}`,
  }));
  expect(await call(url)).toEqual({ ok: true, text: 'done' });
  expect(methods).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
});

it('reports failures without the address, which holds a token', async () => {
  const refused = await gateway(() => ({ status: 401 }));
  expect(await call(refused.url)).toEqual({
    ok: false,
    refused: true,
    text: 'the gateway answered with HTTP status 401',
  });
  server?.close();
  const nobody = await call('http://127.0.0.1:9/mcp?token=synthetic-token');
  expect(nobody.ok).toBe(false);
  expect(nobody.text).not.toContain('synthetic-token');
});

it('stops when the turn is interrupted', async () => {
  const { url } = await gateway(() => 'hang');
  await expect(call(url, AbortSignal.timeout(200))).rejects.toThrow();
});
