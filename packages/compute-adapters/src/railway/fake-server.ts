import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeRailwaySandbox {
  id: string;
  name: string;
  status: string;
  createdAt: Date;
  failureReason: string | null;
  /** The create request as it was sent. */
  input: Record<string, unknown>;
}
export interface RailwayExec {
  command: string;
  env: Record<string, string>;
}
interface ExecResult {
  exitCode: number;
  stdout?: string;
  stderr?: string;
  timedOut?: boolean;
}

/**
 * - `lose-answer`: the call takes effect, then the connection breaks.
 * - `drop`: the connection breaks before anything happens.
 * - a number: that HTTP status, without effect.
 * - other text: that GraphQL error, without effect.
 */
export type RailwayFault = 'lose-answer' | 'drop' | number | (string & {});

export const RAILWAY_TOKEN = 'synthetic-railway-token-0001';
export const PROJECT_ID = '0193f3a0-0000-4000-8000-0000000000b1';
export const ENVIRONMENT_ID = '0193f3a0-0000-4000-8000-0000000000e1';
const EXEC_TOKEN = 'synthetic-exec-session-token';
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

/** The parts of Railway's API and exec gateway that the adapter uses, as seen on 2026-12-29. */
export class FakeRailway {
  readonly sandboxes = new Map<string, FakeRailwaySandbox>();
  readonly calls: { operation: string; variables: Record<string, unknown> }[] = [];
  readonly execs: RailwayExec[] = [];
  readonly url: string;
  transitionMs = 5;
  pageSize = 100;
  /** Says that there are more pages, but not where the next one starts. */
  losesCursor = false;
  /** The statuses that the next looks at a sandbox show instead of its own, one for each. */
  readonly nextStatuses: string[] = [];
  /** Status that new sandboxes end up in. */
  startsAs = 'RUNNING';
  /** What Railway does not do: accept a name twice. */
  allowDuplicates = false;
  limits: unknown = {
    vms: {
      cpu: 2,
      memoryBytes: 2_000_000_000,
      sandboxDefaultCpu: 2,
      sandboxDefaultMemoryBytes: 2_000_000_000,
    },
    sandboxes: { maxIdleTimeoutMinutes: 43_200 },
  };
  /** Commands for which this is true outlive the first answer, by two further ones. */
  isSlow: (exec: RailwayExec) => boolean = () => false;
  onExec: (exec: RailwayExec) => ExecResult = () => ({ exitCode: 0 });
  readonly #server: Server;
  readonly #faults: { operation: string; fault: RailwayFault }[] = [];
  readonly #sessions = new Map<string, { waits: number; result: ExecResult }>();
  #made = 0;

  private constructor(server: Server) {
    this.#server = server;
    this.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    server.on('request', (request: IncomingMessage, response: ServerResponse) => {
      void this.#handle(request, response);
    });
  }

  static async start(): Promise<FakeRailway> {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return new FakeRailway(server);
  }

  /** The next call of this operation fails this way. Faults for the same operation queue up. */
  failNext(operation: string, fault: RailwayFault): void {
    this.#faults.push({ operation, fault });
  }
  count(operation: string): number {
    return this.calls.filter((call) => call.operation === operation).length;
  }
  add(name: string, status = 'RUNNING', input: Record<string, unknown> = {}): FakeRailwaySandbox {
    const id = `sb-${String(++this.#made).padStart(4, '0')}`;
    const createdAt = new Date(Date.now() + this.#made);
    const sandbox = { id, name, status, createdAt, failureReason: null, input };
    this.sandboxes.set(id, sandbox);
    return sandbox;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { method = '', url = '', headers } = request;
    const text = Buffer.concat(chunks).toString();
    const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
    const graphql = url === '/graphql/v2';
    const operation = graphql
      ? (/\{\s*(\w+)\s*\(/.exec(String(body['query']))?.[1] ?? '')
      : url.startsWith('/exec')
        ? `${method} exec`
        : 'shell-session';
    const variables = (body['variables'] ?? body) as Record<string, unknown>;
    this.calls.push({ operation, variables });

    const at = this.#faults.findIndex((entry) => entry.operation === operation);
    const fault = at < 0 ? undefined : this.#faults.splice(at, 1)[0]?.fault;
    if (fault === 'drop') {
      request.socket.destroy();
      return;
    }
    const answer = (status: number, json: unknown) => {
      if (fault === 'lose-answer') {
        request.socket.destroy();
        return;
      }
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(typeof json === 'string' ? json : JSON.stringify(json));
    };
    const refuse = (message: string, code = 'BAD_USER_INPUT') => {
      answer(200, { errors: [{ message, extensions: { code } }], data: null });
    };
    if (typeof fault === 'number') answer(fault, { errors: [{ message: 'an injected fault' }] });
    else if (fault !== undefined && fault !== 'lose-answer') refuse(fault, 'INTERNAL_SERVER_ERROR');
    else if (url.startsWith('/exec')) {
      if (headers.authorization === `Bearer ${EXEC_TOKEN}`) this.#exec(method, url, body, answer);
      else answer(401, 'unauthorized');
    } else if (headers.authorization !== `Bearer ${RAILWAY_TOKEN}`) {
      refuse(`Not Authorized: ${headers.authorization ?? ''}`, 'INTERNAL_SERVER_ERROR');
    } else if (graphql)
      this.#graphql(
        operation,
        variables,
        (data) => {
          answer(200, { data });
        },
        refuse,
      );
    else answer(200, { token: EXEC_TOKEN, baseUrl: `${this.url}/exec`, expiresInSec: 300 });
  }

  #graphql(
    operation: string,
    variables: Record<string, unknown>,
    answer: (data: unknown) => void,
    refuse: (message: string, code?: string) => void,
  ): void {
    const input = variables['input'] as Record<string, unknown> | undefined;
    const sandbox = this.sandboxes.get(String(variables['id']));
    if (operation === 'project') {
      const edges = [{ node: { id: ENVIRONMENT_ID, name: 'production' } }];
      answer({ project: { subscriptionPlanLimit: this.limits, environments: { edges } } });
    } else if ((input?.['environmentId'] ?? variables['environment']) !== ENVIRONMENT_ID) {
      refuse('Not Authorized', 'INTERNAL_SERVER_ERROR');
    } else if (operation === 'sandboxCreate' && input) {
      const name = String(input['name']);
      const { memoryGB: memory = 2, cpu = 2 } = input['resources'] as { memoryGB?: number; cpu?: number };
      const live = [...this.sandboxes.values()].filter(({ status }) => status !== 'DESTROYED');
      if (!NAME.test(name)) refuse('A sandbox name is 1 to 63 letters, digits, dots, dashes or underscores');
      else if (cpu > 2) refuse('cpu must be greater than 0 and at most 2 vCPU');
      else if (memory > 2) refuse('memoryGB must be at least 0.000000001 GB (1 byte) and at most 2 GB');
      else if (!this.allowDuplicates && live.some((other) => other.name === name)) {
        refuse(`A sandbox named "${name}" already exists in this environment`);
      } else {
        const made = this.add(name, 'CREATING', input);
        setTimeout(() => {
          if (made.status !== 'CREATING') return;
          made.status = this.startsAs;
          if (made.status === 'FAILED') made.failureReason = 'IMAGE_NOT_FOUND';
        }, this.transitionMs).unref();
        answer({ sandboxCreate: { id: made.id } });
      }
    } else if (operation === 'sandbox') {
      const status = this.nextStatuses.shift();
      answer({ sandbox: sandbox ? view({ ...sandbox, ...(status && { status }) }) : null });
    } else if (operation === 'sandboxDestroy') {
      if (sandbox && sandbox.status !== 'DESTROYED') {
        sandbox.status = 'DESTROYING';
        setTimeout(() => (sandbox.status = 'DESTROYED'), this.transitionMs).unref();
      }
      answer({ sandboxDestroy: sandbox ? view(sandbox) : null });
    } else if (operation === 'sandboxHeartbeat') {
      answer({ sandboxHeartbeat: sandbox ? view(sandbox) : null });
    } else if (operation === 'sandboxes') {
      const found = [...this.sandboxes.values()].filter(({ status }) => status !== 'DESTROYED');
      const from = Number(variables['after'] ?? 0);
      const to = from + this.pageSize;
      const edges = found.slice(from, to).map((node) => ({ node: view(node) }));
      answer({
        sandboxes: {
          edges,
          pageInfo: { hasNextPage: to < found.length, endCursor: this.losesCursor ? null : String(to) },
        },
      });
    } else refuse(`Cannot query field "${operation}"`, 'GRAPHQL_VALIDATION_FAILED');
  }

  #exec(
    method: string,
    url: string,
    body: Record<string, unknown>,
    answer: (status: number, json: unknown) => void,
  ): void {
    const [, , , , sessionName = '', logs] = url.replace(/\?.*/, '').split('/');
    if (method === 'POST') {
      const exec = body as unknown as RailwayExec;
      this.execs.push(exec);
      const result = this.onExec(exec);
      const name = `session-${String(this.execs.length)}`;
      if (this.isSlow(exec)) {
        this.#sessions.set(name, { waits: 1, result });
        answer(202, { sessionName: name, running: true });
      } else {
        const { exitCode, stdout = '', stderr = '', timedOut = false } = result;
        answer(200, { sessionName: name, exitCode, stdout, stderr, timedOut });
      }
      return;
    }
    const session = this.#sessions.get(sessionName);
    if (!session) answer(404, 'no such session');
    else if (logs) {
      const { stdout = '', stderr = '' } = session.result;
      const lines = [
        { type: 'started' },
        // In pieces, as they come from a real log.
        { type: 'stdout', data: stdout.slice(0, 5) },
        { type: 'stderr', data: stderr },
        { type: 'stdout', data: stdout.slice(5) },
      ];
      answer(200, lines.map((line) => JSON.stringify(line)).join('\n'));
    } else if (session.waits-- > 0) answer(202, { sessionName, running: true });
    // The output of a command that took long is only in the log.
    else answer(200, { sessionName, running: false, exitCode: session.result.exitCode });
  }
}

const view = ({ id, name, status, createdAt, failureReason, input }: FakeRailwaySandbox) => ({
  id,
  name,
  status,
  createdAt: createdAt.toISOString(),
  failureReason,
  destroyAfterIdleMinutes: input['destroyAfterIdleMinutes'] ?? 5,
});
