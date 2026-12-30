import { setTimeout as sleep } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';
import { z } from 'zod';
import type { MachineShell, Outcome, Script } from '../bootstrap.ts';
import { ComputeRejectedError, ComputeTimeoutError } from '../errors.ts';

export interface RailwayClientOptions {
  /** Holds `/graphql/v2` and `/api/v1`. */
  baseUrl: string;
  token: string;
  /** For one attempt of an ordinary call. */
  timeoutMs: number;
  /** Before the second attempt. Doubles for each further one. */
  retryDelayMs: number;
}

const MAX_ATTEMPTS = 4;
/** The exec gateway answers after about a minute, whether or not the command has ended. */
const EXEC_ANSWER_MS = 90_000;
/** Exec sessions last five minutes. */
const SESSION_MS = 200_000;
/** Linux allows 128 KiB for one argument. */
const CHUNK = 90_000;
const OUTPUT_BYTES = 1_000_000;
/** The gateway starts commands without one. */
const PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

const GraphqlAnswer = z.object({
  data: z.unknown().optional(),
  errors: z
    .array(
      z.object({ message: z.string(), extensions: z.object({ code: z.string().optional() }).optional() }),
    )
    .optional(),
});
const ShellSession = z.object({ token: z.string().min(1), baseUrl: z.url() });
const Exec = z.object({
  sessionName: z.string().optional(),
  running: z.boolean().optional(),
  exitCode: z.number().nullish(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  timedOut: z.boolean().optional(),
});
const LogLine = z.object({ type: z.string(), data: z.string() });

interface HttpAnswer {
  status: number;
  text: string;
}
interface HttpCall {
  what: string;
  method: 'GET' | 'POST';
  url: string;
  token: string;
  body?: unknown;
  timeoutMs?: number;
  /** Repeating the call is harmless, so it is repeated when its outcome is unknown. */
  idempotent?: boolean;
}

/**
 * Calls Railway. Throws `ComputeTimeoutError` when it is not known whether a call took effect or when
 * Railway is busy, and `ComputeRejectedError` when Railway refused it.
 */
export class RailwayClient {
  readonly #options: RailwayClientOptions;

  constructor(options: RailwayClientOptions) {
    this.#options = options;
  }

  /**
   * Runs a query or a mutation, again if its outcome is unknown. Every mutation used here allows that:
   * names are unique, and destroying twice changes nothing.
   */
  async graphql<T>(schema: z.ZodType<T>, query: string, variables: Record<string, unknown>): Promise<T> {
    const { baseUrl, token } = this.#options;
    const what = `Railway ${/(\w+)\s*\(/.exec(query.slice(query.indexOf('{')))?.[1] ?? 'query'}`;
    const { text } = await this.#http({
      what,
      method: 'POST',
      url: `${baseUrl}/graphql/v2`,
      token,
      body: { query, variables },
      idempotent: true,
    });
    const answer = GraphqlAnswer.parse(JSON.parse(text));
    const [problem] = answer.errors ?? [];
    if (!problem) return schema.parse(answer.data);
    const message = `${what}: ${this.#clean(problem.message).slice(0, 500)}`;
    // Railway gives the code of an internal error to a missing permission too.
    const unknown = problem.extensions?.code === 'INTERNAL_SERVER_ERROR' && !/not authorized/i.test(message);
    throw unknown ? new ComputeTimeoutError(message) : new ComputeRejectedError(message);
  }

  /** A root shell in a running sandbox, through the exec gateway. */
  shell(environmentId: string, sandboxId: string): MachineShell {
    let session: { token: string; baseUrl: string; at: number } | undefined;
    const open = async () => {
      if (session && performance.now() - session.at < SESSION_MS) return session;
      const { text } = await this.#http({
        what: 'Railway shell session',
        method: 'POST',
        url: `${this.#options.baseUrl}/api/v1/shell-sessions`,
        token: this.#options.token,
        body: { environmentId, instanceId: sandboxId, kind: 'sandbox', scope: 'shell' },
        idempotent: true,
      });
      const { token, baseUrl } = ShellSession.parse(JSON.parse(text));
      // Commands and their secrets go there, so it must not be in the clear.
      if (new URL(baseUrl).protocol !== 'https:' && this.#options.baseUrl.startsWith('https:')) {
        throw new ComputeRejectedError('Railway named an exec gateway without TLS');
      }
      session = { token, baseUrl: `${baseUrl.replace(/\/$/, '')}/http/exec`, at: performance.now() };
      return session;
    };
    const call = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<HttpAnswer> => {
      const { token, baseUrl } = await open();
      const url = `${baseUrl}${path}`;
      const idempotent = method === 'GET';
      return this.#http({
        what: 'Railway exec',
        method,
        url,
        token,
        body,
        timeoutMs: EXEC_ANSWER_MS,
        idempotent,
      });
    };

    const run = async ({ command, env }: Script, timeoutMs: number): Promise<Outcome> => {
      const deadline = performance.now() + timeoutMs;
      const { text: first } = await call('POST', '', {
        command,
        env: { PATH, ...env },
        cwd: '/',
        wait: true,
        timeoutSec: Math.ceil(timeoutMs / 1000),
        maxOutputBytes: OUTPUT_BYTES,
      });
      let answer = Exec.parse(JSON.parse(first));
      const { sessionName } = answer;
      const detached = answer.running === true;
      while (answer.running) {
        if (sessionName === undefined || performance.now() > deadline) {
          return { exitCode: null, stdout: '', stderr: '', reason: 'still running' };
        }
        const { text } = await call('GET', `/${encodeURIComponent(sessionName)}?wait=true`);
        answer = Exec.parse(JSON.parse(text));
      }
      if (answer.timedOut) return { exitCode: null, stdout: '', stderr: '', reason: 'timed out' };
      const { exitCode, stdout = '', stderr = '' } = answer;
      if (!detached) return { exitCode, stdout, stderr };
      // What a command printed that outlived the first answer is only in its log.
      const { text } = await call('GET', `/${encodeURIComponent(sessionName ?? '')}/logs`);
      const lines = text.split('\n').flatMap((line) => LogLine.safeParse(parse(line)).data ?? []);
      const output = (type: string) =>
        lines.flatMap((line) => (line.type === type ? [line.data] : [])).join('');
      return { exitCode, stdout: output('stdout'), stderr: output('stderr') };
    };

    return {
      run,
      /** The gateway takes no files and no standard input, so the content travels in commands. */
      async upload(path, content) {
        const encoded = gzipSync(content).toString('base64');
        const parts = `${path}.parts`;
        const step = async (command: string, env: Record<string, string>) => {
          const { exitCode, stderr, reason } = await run({ command, env: { ...env, TARGET: path } }, 60_000);
          if (exitCode === 0) return;
          if (exitCode == null) throw new ComputeTimeoutError(`the upload did not finish: ${reason ?? ''}`);
          throw new Error(`the upload failed with ${String(exitCode)}: ${stderr.slice(-300)}`);
        };
        await step(`rm -rf "$TARGET.parts" && mkdir -m 700 "$TARGET.parts"`, {});
        const names: string[] = [];
        for (let at = 0; at < encoded.length; at += CHUNK) {
          const name = `${parts}/${String(names.length).padStart(5, '0')}`;
          names.push(name);
          // Each part is a file of its own, so that sending one again does no harm.
          await step(`printf %s '${encoded.slice(at, at + CHUNK)}' > "$PART"`, { PART: name });
        }
        await step(
          `set -o pipefail; cat "$TARGET.parts"/* | base64 -d | gzip -d > "$TARGET.new" && ` +
            `mv "$TARGET.new" "$TARGET" && rm -rf "$TARGET.parts"`,
          {},
        );
      },
    };
  }

  async #http(call: HttpCall): Promise<HttpAnswer> {
    const { what, method, url, token, body, timeoutMs, idempotent = false } = call;
    for (let attempt = 1; ; attempt++) {
      const last = attempt >= MAX_ATTEMPTS;
      const delayMs = this.#options.retryDelayMs * 2 ** (attempt - 1);
      let status: number;
      let text: string;
      try {
        const response = await fetch(url, {
          method,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          ...(body !== undefined && { body: JSON.stringify(body) }),
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs ?? this.#options.timeoutMs),
        });
        status = response.status;
        text = await response.text();
      } catch (error) {
        if (idempotent && !last) {
          await sleep(delayMs);
          continue;
        }
        throw new ComputeTimeoutError(`${what} did not answer: ${reasonOf(error)}`);
      }
      if (status < 300) return { status, text };
      const { data } = GraphqlAnswer.safeParse(parse(text));
      const detail = data?.errors?.[0]?.message ?? text;
      const message = `${what} answered ${String(status)}: ${this.#clean(detail, token).slice(0, 300)}`;
      const busy = status === 429;
      if (!busy && status < 500 && status !== 408) throw new ComputeRejectedError(message);
      if (last || !(busy || idempotent)) throw new ComputeTimeoutError(message);
      await sleep(delayMs);
    }
  }

  /** Call it before a message is cut: a part of a token would not be found. */
  #clean(message: string, other = this.#options.token): string {
    return message.replaceAll(this.#options.token, '[redacted]').replaceAll(other, '[redacted]');
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** `fetch` hides the reason in `cause`. Only its code is used: a message may hold anything. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  if (error.name === 'TimeoutError') return 'timed out';
  const cause = error.cause as { code?: unknown } | undefined;
  return typeof cause?.code === 'string' ? cause.code : error.name;
}
