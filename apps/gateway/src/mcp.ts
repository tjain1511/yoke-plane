/* eslint-disable @typescript-eslint/no-deprecated --
   The SDK keeps `Server` for uses like this one. `McpServer` wants every tool registered with a schema. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  CancelledNotificationSchema,
  ListToolsRequestSchema,
  type RequestId,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { hashToken } from '@yoke/db';
import { authenticate, type Caller, inLogs } from './access.ts';
import { callTool } from './calls.ts';
import { listCallerTools } from './catalogue.ts';
import type { Gateway } from './dependencies.ts';
import { isPlatformTool, platformTools, runPlatformTool } from './platform-tools.ts';

interface RunningCall {
  turnId: string;
  requestId: RequestId;
  abort: AbortController;
}
interface OpenStream {
  organizationId: string;
  /** Checks access again, and tells the client when its tools changed. */
  check: () => Promise<void>;
}
interface HttpExchange {
  request: IncomingMessage;
  response: ServerResponse;
  /** The parsed JSON body of a POST. */
  body: unknown;
}

const isToolCall = (body: unknown): boolean =>
  (Array.isArray(body) ? body : [body]).some(
    (message: unknown) =>
      typeof message === 'object' &&
      message !== null &&
      'method' in message &&
      message.method === 'tools/call',
  );

/**
 * The MCP server of each session, over Streamable HTTP. It keeps no state between requests, so any
 * instance can answer any of them; the token says who is calling. Calls answer as an event stream,
 * which stays alive while an approval is open, and everything else as plain JSON.
 */
export class McpEndpoint {
  readonly #gateway: Gateway;
  readonly #calls = new Set<RunningCall>();
  readonly #streams = new Set<OpenStream>();
  readonly #open = new Set<Promise<void>>();
  readonly #stopping = new AbortController();

  constructor(gateway: Gateway) {
    this.#gateway = gateway;
  }

  /** Answers one request of an authenticated caller. Resolves when the response is over. */
  async handle(caller: Caller, token: string, exchange: HttpExchange): Promise<void> {
    const done = this.#exchange(caller, token, exchange);
    this.#open.add(done);
    await done.finally(() => this.#open.delete(done));
  }

  /** Connectors, or who may use them, changed in this organization. */
  accessChanged(organizationId: string): void {
    this.#checkStreams((stream) => stream.organizationId === organizationId);
  }
  checkAllStreams(): void {
    this.#checkStreams(() => true);
  }

  /** Withdraws open questions, cancels calls and ends streams. */
  async close(): Promise<void> {
    this.#stopping.abort();
    await Promise.allSettled(this.#open);
  }

  async #exchange(caller: Caller, token: string, exchange: HttpExchange): Promise<void> {
    const { request, response, body } = exchange;
    const { log } = this.#gateway;
    // The caller left while the token was looked up. No event would ever say that it is over.
    if (response.destroyed) return;
    const server = this.#createServer(caller, response);
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: !isToolCall(body) });
    transport.onerror = (error) => {
      // At the level of the request's own line, which shows the status without the reason.
      log.info({ ...inLogs(caller), problem: error.message }, 'MCP request refused');
    };
    const closed = new Promise<void>((resolve) => {
      response.once('close', resolve);
    });
    const isOpen = () => !response.writableEnded && !response.destroyed;
    const end = () => {
      response.end();
      if (request.method === 'GET') response.destroy();
    };
    await server.connect(transport);
    let watch: (() => void) | undefined;
    if (request.method === 'GET') {
      watch = await this.#watch(caller, token, server, end);
      this.#stopping.signal.addEventListener('abort', end, { once: true });
      if (this.#stopping.signal.aborted) end();
    }
    try {
      // Ended while its tools were looked up, at shutdown for example. There is nothing left to answer.
      if (isOpen()) await transport.handleRequest(request, response, body);
      await closed;
    } finally {
      watch?.();
      this.#stopping.signal.removeEventListener('abort', end);
      await server.close();
    }
  }

  #createServer(caller: Caller, response: ServerResponse): Server {
    const gateway = this.#gateway;
    const server = new Server(
      { name: 'yoke', version: '1.0.0' },
      { capabilities: { tools: { listChanged: true } } },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        ...(await listCallerTools(gateway, caller)).map(
          ({ name, tool }) => ({ ...tool.definition, name }) as Tool,
        ),
        ...(await platformTools(gateway, caller)),
      ],
    }));
    server.setNotificationHandler(CancelledNotificationSchema, ({ params }) => {
      this.#cancel(caller.turnId, params.requestId);
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
      const abort = new AbortController();
      const call: RunningCall = { turnId: caller.turnId, requestId: extra.requestId, abort };
      const gone = () => {
        abort.abort();
      };
      response.once('close', gone);
      const progressToken = params._meta?.progressToken;
      let progress = 0;
      const ticker = setInterval(() => {
        if (progressToken === undefined) return;
        const message = 'The tool call is still waiting or running';
        const report = { progressToken, progress: ++progress, message };
        extra.sendNotification({ method: 'notifications/progress', params: report }).catch(() => undefined);
      }, gateway.timings.progressMs);
      this.#calls.add(call);
      try {
        const signal = AbortSignal.any([abort.signal, this.#stopping.signal]);
        const asked = { name: params.name, args: params.arguments };
        if (isPlatformTool(asked.name)) return await runPlatformTool(gateway, caller, asked, signal);
        return await callTool(gateway, caller, asked, signal);
      } catch (error) {
        gateway.log.error({ err: error, ...inLogs(caller) }, 'tool call failed unexpectedly');
        throw new Error('the gateway could not run the tool call', { cause: error });
      } finally {
        clearInterval(ticker);
        response.off('close', gone);
        this.#calls.delete(call);
      }
    });
    return server;
  }

  /**
   * A cancellation arrives as a request of its own. Request IDs are unique per client only, so when
   * two clients of one turn have a call with this ID, neither is cancelled.
   */
  #cancel(turnId: string, requestId: RequestId | undefined): void {
    const matching = [...this.#calls].filter(
      (call) => call.turnId === turnId && call.requestId === requestId,
    );
    if (matching.length === 1) matching[0]?.abort.abort();
  }

  /** Tells the client on this stream when its tool list changes. Returns the way to stop. */
  async #watch(caller: Caller, token: string, server: Server, end: () => void): Promise<() => void> {
    const gateway = this.#gateway;
    const current = async () =>
      hashToken(
        JSON.stringify([
          ...(await listCallerTools(gateway, caller)).map(({ name, tool }) => [name, tool.hash]),
          ...(await platformTools(gateway, caller)).map(({ name }) => name),
        ]),
      );
    let known = await current();
    const run = async () => {
      if (!(await authenticate(gateway, { sessionId: caller.sessionId, token }))) {
        end();
        return;
      }
      const latest = await current();
      if (latest === known) return;
      known = latest;
      await server.sendToolListChanged();
    };
    // One after the other, so that an older answer never replaces a newer one.
    let last = Promise.resolve();
    const stream: OpenStream = {
      organizationId: caller.organizationId,
      check: () => (last = last.catch(() => undefined).then(run)),
    };
    this.#streams.add(stream);
    const timer = setInterval(() => {
      this.#checkStreams((other) => other === stream);
    }, gateway.timings.streamCheckMs);
    return () => {
      clearInterval(timer);
      this.#streams.delete(stream);
    };
  }

  #checkStreams(which: (stream: OpenStream) => boolean): void {
    for (const stream of this.#streams) {
      if (!which(stream)) continue;
      stream.check().catch((error: unknown) => {
        this.#gateway.log.warn({ err: error }, 'could not check a notification stream');
      });
    }
  }
}
