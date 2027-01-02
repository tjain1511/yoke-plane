import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeSandbox {
  id: string;
  status: string;
  labels: Record<string, string>;
  createdAt: Date;
  timeoutSeconds: number;
  timeoutAt: Date;
  error: string | null;
  /** The create request as it was sent. */
  request: Record<string, unknown>;
}

interface ExecRequest {
  shellCommand: string;
  env: Record<string, string>;
  user: string;
}

export interface RecordedCall {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
}

/**
 * - `lose-answer`: the call takes effect, then the connection breaks.
 * - `drop`: the connection breaks before anything happens.
 * - `hang`: nothing happens and no answer comes.
 * - a number: that HTTP status, without effect. An object: with that error.
 */
export type HttpFault =
  'lose-answer' | 'drop' | 'hang' | number | { status: number; code: string; message: string };

export const API_KEY = 'synthetic-daytona-key-0001';
export const MAX_TIMEOUT_SECONDS = 86_400;
export const MAX_MEMORY_MIB = 32_768;
export const MAX_CORES = 64;
export const MAX_DISK_MIB = 524_288;

/** The parts of the Daytona API that the adapter uses, as they were seen to behave (2026-12-29). */
export class FakeDaytona {
  readonly sandboxes = new Map<string, FakeSandbox>();
  readonly calls: RecordedCall[] = [];
  readonly uploads = new Map<string, Buffer>();
  readonly url: string;
  /** Changes a sandbox some time after it was asked to. */
  transitionMs = 5;
  /** How far the label search lags behind. */
  searchLagMs = 0;
  pageSize = 200;
  limitsStatus = 200;
  /** What the next looks at a sandbox show instead of how it is, one for each. */
  readonly nextViews: Record<string, unknown>[] = [];
  /** Status that new sandboxes end up in. */
  startsAs = 'running';
  toolboxUrl: string;
  now: () => Date = () => new Date();
  onExec: (request: ExecRequest) => { exitCode: number | null; stdout?: string; stderr?: string } = () => ({
    exitCode: 0,
  });
  readonly #server: Server;
  readonly #keys = new Map<string, { id: string; body: string }>();
  readonly #faults: { method: string; path: RegExp; fault: HttpFault }[] = [];
  /** What the search shows. */
  #index: FakeSandbox[] = [];
  #created = 0;

  private constructor(server: Server) {
    this.#server = server;
    this.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    this.toolboxUrl = `${this.url}/toolbox`;
    server.on('request', (request: IncomingMessage, response: ServerResponse) => {
      void this.#handle(request, response);
    });
  }

  static async start(): Promise<FakeDaytona> {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return new FakeDaytona(server);
  }

  /** The next matching call fails this way. Faults for the same call queue up. */
  failNext(method: string, path: RegExp, fault: HttpFault): void {
    this.#faults.push({ method, path, fault });
  }

  count(method: string, path: RegExp): number {
    return this.calls.filter((call) => call.method === method && path.test(call.path)).length;
  }

  /** Changes a sandbox from outside, as an operator or a timer of Daytona would. */
  set(id: string, status: string): void {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox) throw new Error(`no sandbox ${id}`);
    sandbox.status = status;
    this.#reindex();
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise((resolve) => this.#server.close(resolve));
  }

  #reindex(): void {
    const existing = [...this.sandboxes.values()].filter(({ status }) => status !== 'deleted');
    const snapshot = existing.map((sandbox) => ({ ...sandbox }));
    if (this.searchLagMs === 0) this.#index = snapshot;
    else setTimeout(() => (this.#index = snapshot), this.searchLagMs).unref();
  }

  #become(sandbox: FakeSandbox, through: string, status: string): void {
    sandbox.status = through;
    this.#reindex();
    setTimeout(() => {
      // Something else happened meanwhile.
      if (sandbox.status !== through) return;
      sandbox.status = status;
      if (status === 'running') this.#restartTimer(sandbox);
      this.#reindex();
    }, this.transitionMs).unref();
  }

  /** Starting and resuming both begin the countdown again. */
  #restartTimer(sandbox: FakeSandbox): void {
    sandbox.timeoutAt = new Date(this.now().getTime() + sandbox.timeoutSeconds * 1000);
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const { method = '', url = '', headers } = request;
    this.calls.push({ method, path: url, headers, body: body.toString() });

    const at = this.#faults.findIndex((entry) => entry.method === method && entry.path.test(url));
    const fault = at < 0 ? undefined : this.#faults.splice(at, 1)[0]?.fault;
    if (fault === 'hang') return;
    if (fault === 'drop') {
      request.socket.destroy();
      return;
    }
    const answer = (status: number, json: unknown) => {
      if (fault === 'lose-answer') {
        request.socket.destroy();
        return;
      }
      response.writeHead(status, { 'content-type': 'application/json', 'retry-after': '0' });
      response.end(JSON.stringify(json));
    };
    const refuse = (status: number, code: string, message: string) => {
      answer(status, { code, message });
    };
    if (typeof fault === 'number') {
      refuse(fault, 'INJECTED', 'an injected fault');
    } else if (typeof fault === 'object') {
      refuse(fault.status, fault.code, fault.message);
    } else if (headers.authorization !== `Bearer ${API_KEY}`) {
      refuse(401, 'UNAUTHORIZED', `invalid key ${headers.authorization ?? ''}`);
    } else {
      this.#route(method, new URL(url, this.url), headers, body, answer, refuse);
    }
  }

  #route(
    method: string,
    url: URL,
    headers: IncomingMessage['headers'],
    body: Buffer,
    answer: (status: number, json: unknown) => void,
    refuse: (status: number, code: string, message: string) => void,
  ): void {
    const json = () => JSON.parse(body.toString()) as Record<string, unknown>;
    const route = `${method} ${url.pathname}`;
    if (route === 'GET /regions') {
      const regions = [
        { id: 'earth', available: true },
        { id: 'us', available: true },
        { id: 'closed', available: false },
      ];
      answer(200, { regions });
      return;
    }
    if (route === 'GET /api-keys/current') {
      answer(200, { context: { org_id: 'org-1' } });
      return;
    }
    if (route === 'GET /orgs/org-1/limits') {
      if (this.limitsStatus !== 200) refuse(this.limitsStatus, 'FORBIDDEN', 'no permission');
      else {
        answer(200, {
          sandbox_resources: {
            max_cores: MAX_CORES,
            max_memory_mib: MAX_MEMORY_MIB,
            max_disk_mib: MAX_DISK_MIB,
          },
          sandbox_timeout: { max_seconds: MAX_TIMEOUT_SECONDS, ceiling_seconds: MAX_TIMEOUT_SECONDS },
        });
      }
      return;
    }
    if (route === 'POST /sandboxes') {
      this.#create(headers['idempotency-key'], json(), answer, refuse);
      return;
    }
    if (route === 'GET /sandboxes/search') {
      this.#search(url.searchParams, answer);
      return;
    }

    const [, area = '', id = '', ...rest] = url.pathname.split('/');
    const sandbox = this.sandboxes.get(id);
    const action = `${method} ${rest.join('/')}`;
    if (!sandbox) {
      refuse(404, 'NOT_FOUND', 'sandbox not found');
    } else if (area === 'toolbox') {
      if (sandbox.status !== 'running') refuse(409, 'CONFLICT', 'sandbox is not running');
      else if (action === 'POST processes') {
        const { exitCode, stdout = '', stderr = '' } = this.onExec(json() as unknown as ExecRequest);
        const frames = [
          { channel: 'stdout', data: stdout },
          { channel: 'stderr', data: stderr },
        ];
        answer(201, { exitCode, reason: exitCode === null ? null : 'exited', logs: { frames } });
      } else if (action === 'POST files/upload') {
        this.uploads.set(url.searchParams.get('path') ?? '', body);
        answer(200, {});
      } else refuse(404, 'NOT_FOUND', 'no such tool');
    } else if (action === 'GET ') {
      answer(200, { ...this.#view(sandbox), ...this.nextViews.shift() });
    } else if (action === 'DELETE ') {
      if (sandbox.status !== 'deleted') this.#become(sandbox, 'deleting', 'deleted');
      answer(202, { id, status: 'deleting' });
    } else if (action === 'PATCH lifecycle-policy') {
      const seconds = Number(json()['timeout_seconds']);
      if (seconds > MAX_TIMEOUT_SECONDS) refuse(400, 'BAD_REQUEST', 'timeout_seconds exceeds the maximum');
      else {
        sandbox.timeoutSeconds = seconds;
        this.#restartTimer(sandbox);
        answer(200, { id, lifecycle_policy: this.#view(sandbox)['lifecycle_policy'] });
      }
    } else if (action === 'POST pause') {
      if (sandbox.status === 'running') this.#become(sandbox, 'pausing', 'paused');
      else if (sandbox.status !== 'paused') {
        refuse(409, 'CONFLICT', 'sandbox is not running');
        return;
      }
      answer(202, { id, status: sandbox.status });
    } else if (action === 'POST resume') {
      if (sandbox.status === 'paused') {
        this.#become(sandbox, 'assigned', 'running');
        answer(202, { id, status: sandbox.status });
      } else refuse(409, 'CONFLICT', 'not resumable (must be paused)');
    } else refuse(404, 'NOT_FOUND', 'no such route');
  }

  #create(
    key: string | string[] | undefined,
    request: Record<string, unknown>,
    answer: (status: number, json: unknown) => void,
    refuse: (status: number, code: string, message: string) => void,
  ): void {
    if (typeof key !== 'string') {
      refuse(400, 'BAD_REQUEST', 'an idempotency key is required');
      return;
    }
    const body = JSON.stringify(request);
    const earlier = this.#keys.get(key);
    if (earlier && this.sandboxes.get(earlier.id)?.status !== 'deleted') {
      if (earlier.body === body) answer(202, { id: earlier.id, status: 'running' });
      else refuse(409, 'CONFLICT', 'this idempotency key is bound to a different create request');
      return;
    }
    const problem = sizeProblem(request);
    if (problem !== null) {
      refuse(400, 'BAD_REQUEST', `bad request: ${problem}`);
      return;
    }
    const policy = request['lifecycle_policy'] as { timeout_seconds: number };
    const id = `sbx_${String(++this.#created)}`;
    const sandbox: FakeSandbox = {
      id,
      status: 'pending',
      labels: request['labels'] as Record<string, string>,
      createdAt: this.now(),
      timeoutSeconds: policy.timeout_seconds,
      timeoutAt: this.now(),
      error: this.startsAs === 'failed' ? 'boot_timed_out' : null,
      request,
    };
    this.#restartTimer(sandbox);
    this.sandboxes.set(id, sandbox);
    this.#keys.set(key, { id, body });
    this.#become(sandbox, 'pending', this.startsAs);
    answer(202, { id, status: 'pending' });
  }

  #search(query: URLSearchParams, answer: (status: number, json: unknown) => void): void {
    const wanted = Object.entries(JSON.parse(query.get('labels') ?? '{}') as Record<string, string>);
    const matches = this.#index.filter(({ labels }) =>
      wanted.every(([name, value]) => labels[name] === value),
    );
    const from = Number(query.get('cursor') ?? 0);
    const to = from + Math.min(this.pageSize, Number(query.get('limit') ?? 100));
    answer(200, {
      sandboxes: matches.slice(from, to).map((sandbox) => this.#view(sandbox)),
      next_cursor: to < matches.length ? String(to) : null,
      total: matches.length,
    });
  }

  #view(sandbox: FakeSandbox): Record<string, unknown> {
    return {
      id: sandbox.id,
      status: sandbox.status,
      error: sandbox.error,
      labels: sandbox.labels,
      created_at: sandbox.createdAt.toISOString(),
      toolbox_proxy_url: this.toolboxUrl,
      ...sizeOf(sandbox.request),
      lifecycle_policy: {
        timeout_seconds: sandbox.timeoutSeconds,
        timeout_at: sandbox.timeoutAt.toISOString(),
        on_timeout: 'delete',
      },
    };
  }
}

/** What a sandbox gets, with the defaults seen on 2027-01-02. */
const sizeOf = (request: Record<string, unknown>) => {
  const cpu = Number(request['cpu'] ?? 1);
  const diskMib = Number(request['disk_mib'] ?? 10_240);
  return {
    cpu,
    cores_max: Number(request['cores_max'] ?? Math.max(16, cpu)),
    memory_mib: Number(request['memory_mib'] ?? 2_048),
    memory_max_mib: Number(request['memory_max_mib'] ?? MAX_MEMORY_MIB),
    disk_mib: diskMib,
    disk_max_mib: Number(request['disk_max_mib'] ?? Math.max(262_144, diskMib)),
  };
};

/** In the words of Daytona, as seen on 2027-01-02. */
function sizeProblem(request: Record<string, unknown>): string | null {
  const size = sizeOf(request);
  const guaranteedMib = String(size.memory_mib);
  if (size.memory_mib > MAX_MEMORY_MIB) {
    return `guaranteed memory_mib ${guaranteedMib} exceeds the system memory_max_mib cap ${String(MAX_MEMORY_MIB)}`;
  }
  if (size.cores_max > MAX_CORES) return `cores_max ${String(size.cores_max)} out of range [0.5, 64]`;
  if (size.disk_max_mib > MAX_DISK_MIB) {
    return `disk_max_mib ${String(size.disk_max_mib)} exceeds your organization's plan limit of ${String(MAX_DISK_MIB)} MiB of disk per sandbox`;
  }
  return null;
}
