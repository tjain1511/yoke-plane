// The high-level McpServer wants its own schemas and answers; this endpoint passes on the API's.
/* eslint-disable @typescript-eslint/no-deprecated */
import { setTimeout as sleep } from 'node:timers/promises';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import {
  CallToolRequestSchema,
  type CallToolResult,
  ErrorCode as RpcErrorCode,
  ListToolsRequestSchema,
  McpError,
  type ServerNotification,
  type ServerRequest,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { ErrorEnvelope, PostMessageAccepted } from '@yoke/contracts';
import { getTurn, listMessages, listPendingApprovals, type Turn, withTenant } from '@yoke/db';
import { isTurnFinished } from '@yoke/domain';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { auditUserAction } from '../audit.ts';
import { type Authentication, bearerToken, tokenAuthentication } from '../auth/authenticate.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError } from '../http/errors.ts';
import { type ApiRequest, MANAGE_TOOLS, SendMessage } from './tools.ts';

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;
type TokenCaller = Extract<Authentication, { kind: 'token' }>;

const LOOK_EVERY_MS = 250;
/** How often a client that waits hears that the turn goes on, and that its token is checked again. */
const REPORT_EVERY_MS = 5_000;

const TOOLS: Tool[] = MANAGE_TOOLS.map(({ name, description, input, readOnly }) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(input, { io: 'input' }) as Tool['inputSchema'],
  annotations: { readOnlyHint: readOnly },
}));

const result = (value: Record<string, unknown>, isError = false): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
  structuredContent: value,
  ...(isError && { isError }),
});

/**
 * Sessions as MCP tools, for agents and other programs outside. Every tool is one request to the
 * public API, made inside this process with the caller's own token. So it is checked, limited,
 * audited and repeated exactly like the same request over HTTP, and can do nothing else.
 */
export function registerManageEndpoint(app: FastifyInstance, deps: ApiDependencies): void {
  const { db, clock } = deps;

  const ask = async (caller: TokenCaller, token: string, request: ApiRequest) => {
    const query = Object.entries(request.query ?? {}).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, String(value)]],
    );
    const { statusCode, body } = await app.inject({
      method: request.method,
      url: `/api/v1/orgs/${caller.apiToken.organizationSlug}${request.path}`,
      query: Object.fromEntries(query) as Record<string, string>,
      headers: {
        authorization: `Bearer ${token}`,
        ...(request.method === 'POST' && {
          'idempotency-key': request.idempotencyKey ?? deps.newId(),
        }),
      },
      ...(request.body && { payload: request.body }),
    });
    return { statusCode, value: JSON.parse(body) as Record<string, unknown> };
  };

  /** Follows a turn until it ends, needs somebody, or `timeoutSeconds` are over. */
  const follow = async (
    caller: TokenCaller,
    turnId: string,
    timeoutSeconds: number,
    extra: Extra,
  ): Promise<Record<string, unknown>> => {
    const { apiToken } = caller;
    const progressToken = extra._meta?.progressToken;
    const started = performance.now();
    let reported = started;
    let turn: Turn | undefined;
    // Its message may go to the agent in a turn that runs already.
    let followed = turnId;
    for (;;) {
      turn = await withTenant(db, apiToken, (trx) => getTurn(trx, apiToken, followed));
      if (turn?.joinedTurnId) {
        followed = turn.joinedTurnId;
        continue;
      }
      const status = turn?.status ?? 'cancelled';
      const now = performance.now();
      if (isTurnFinished(status) || status === 'awaiting_approval') break;
      if (now - started >= timeoutSeconds * 1000 || extra.signal.aborted) break;
      if (now - reported >= REPORT_EVERY_MS) {
        reported = now;
        if (!(await caller.stillValid())) throw new McpError(RpcErrorCode.InvalidRequest, 'token revoked');
        if (progressToken !== undefined) {
          const progress = Math.round((now - started) / 1000);
          await extra.sendNotification({
            method: 'notifications/progress',
            params: { progressToken, progress, total: timeoutSeconds, message: status },
          });
        }
      }
      await sleep(LOOK_EVERY_MS);
    }
    if (!turn) return { status: 'cancelled' };
    const { sessionId, status, error } = turn;
    return withTenant(db, apiToken, async (trx) => {
      const messages = isTurnFinished(status) ? await listMessages(trx, apiToken, { sessionId }) : [];
      const answers = messages.filter(
        (message) => message.turnId === followed && message.role === 'assistant',
      );
      const approvals =
        status === 'awaiting_approval' ? await listPendingApprovals(trx, apiToken, sessionId) : [];
      return {
        status,
        answer: answers.at(-1)?.body ?? null,
        error,
        pendingApprovals: approvals.map(({ approval }) => approval),
        timedOut: !isTurnFinished(status) && status !== 'awaiting_approval',
      };
    });
  };

  const run = async (
    caller: TokenCaller,
    token: string,
    name: string,
    args: unknown,
    extra: Extra,
  ): Promise<{ answer: CallToolResult; code: string | null }> => {
    const tool = MANAGE_TOOLS.find((candidate) => candidate.name === name);
    if (!tool) throw new McpError(RpcErrorCode.InvalidParams, 'there is no such tool');
    const input = z.strictObject(tool.input.shape).safeParse(args ?? {});
    const refuse = (error: ErrorEnvelope['error']) => ({
      answer: result({ error }, true),
      code: error.code,
    });
    if (!input.success) {
      return refuse({ code: 'validation_failed', message: z.prettifyError(input.error) });
    }
    const waiting = tool.input === SendMessage ? SendMessage.parse(input.data) : undefined;
    if (waiting?.wait && !caller.apiToken.scopes.includes('session.read_own')) {
      const message = 'waiting for the answer needs the scope session.read_own; use wait: false';
      return refuse({ code: 'forbidden', message });
    }
    const { statusCode, value } = await ask(caller, token, tool.request(input.data as never));
    if (statusCode >= 400) return refuse(ErrorEnvelope.parse(value).error);
    if (!waiting?.wait) return { answer: result(value), code: null };
    const { turnId } = PostMessageAccepted.parse(value);
    const ended = await follow(caller, turnId, waiting.timeoutSeconds, extra);
    return { answer: result({ ...value, ...ended }), code: null };
  };

  const serve = (caller: TokenCaller, token: string): Server => {
    const server = new Server({ name: 'yoke-manage', version: '1' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: TOOLS }));
    server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
      const { answer, code } = await run(caller, token, params.name, params.arguments, extra);
      const sessionId = z.object({ sessionId: z.uuid() }).safeParse(params.arguments).data?.sessionId;
      const { apiToken } = caller;
      await auditUserAction(db, clock, {
        organizationId: apiToken.organizationId,
        userId: caller.user.id,
        via: { kind: 'api_token', id: apiToken.id },
        action: 'mcp.call',
        target: { type: sessionId === undefined ? 'organization' : 'session', id: sessionId ?? null },
        outcome: code === null ? 'ok' : code === 'forbidden' ? 'denied' : 'failed',
        detail: { tool: params.name, ...(code !== null && { code }) },
      });
      return answer;
    });
    return server;
  };

  app.post('/mcp/v1/manage', async (request, reply) => {
    // For programs only. A page in somebody's browser has no business here.
    if (request.headers.origin !== undefined) {
      throw new ApiError('forbidden', 'requests from web pages are not accepted');
    }
    const token = bearerToken(request);
    if (token === undefined) {
      reply.header('www-authenticate', 'Bearer');
      throw new ApiError('unauthenticated', 'send an API token as Authorization: Bearer');
    }
    const caller = await tokenAuthentication(deps, token);
    if (caller.kind !== 'token') throw new Error('a token did not authenticate as one');
    // Each request stands alone, so any replica can answer it. Answers are streams, for progress.
    const transport = new StreamableHTTPServerTransport({});
    const server = serve(caller, token);
    reply.hijack();
    reply.raw.on('close', () => {
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      request.log.error({ err: error }, 'a management request failed');
      if (!reply.raw.headersSent) reply.raw.writeHead(500);
      reply.raw.end();
    }
  });
  // MCP clients expect exactly this status from a server without a stream or sessions of its own.
  app.route({
    method: ['GET', 'DELETE'],
    url: '/mcp/v1/manage',
    handler: (_request, reply) =>
      reply
        .code(405)
        .header('allow', 'POST')
        .send({ error: { code: 'validation_failed', message: 'send MCP messages with POST' } }),
  });
}
