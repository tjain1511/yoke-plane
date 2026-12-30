import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { ResponseTooLargeError } from './errors.ts';

const STOP_GRACE_MS = 2_000;

export interface StdioTarget {
  command: string;
  args: string[];
  /** What the command gets besides PATH and HOME. */
  environment: Record<string, string>;
}

/**
 * Runs a connector as a child process and speaks MCP over its stdin and stdout. The SDK's own
 * transport also passes on USER, SHELL and others. This one gives the command PATH, an empty HOME of
 * its own and what the connector declares, so nothing of the gateway's environment can leak.
 */
export class StdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: Transport['onmessage'];
  readonly #target: StdioTarget;
  readonly #maxBytes: number;
  #child: ChildProcess | undefined;
  #home: string | undefined;
  #closed = false;

  constructor(target: StdioTarget, { maxResponseBytes }: { maxResponseBytes: number }) {
    this.#target = target;
    this.#maxBytes = maxResponseBytes;
  }

  async start(): Promise<void> {
    const { command, args, environment } = this.#target;
    const home = await mkdtemp(join(tmpdir(), 'yoke-connector-'));
    this.#home = home;
    const child = spawn(command, args, {
      cwd: home,
      env: { PATH: process.env['PATH'], HOME: home, ...environment },
      // Not kept: what a command writes there is up to it and may hold its credential.
      stdio: ['pipe', 'pipe', 'ignore'],
      // A group of its own, so that everything it starts ends with it.
      detached: true,
    });
    this.#child = child;
    child.on('close', () => {
      void this.#ended();
    });
    const buffer = new ReadBuffer({ maxBufferSize: this.#maxBytes });
    child.stdout.on('data', (chunk: Buffer) => {
      try {
        buffer.append(chunk);
      } catch {
        this.onerror?.(new ResponseTooLargeError('response too large'));
        void this.close();
        return;
      }
      for (;;) {
        try {
          const message = buffer.readMessage();
          if (!message) return;
          this.onmessage?.(message);
        } catch (error) {
          // Some servers print other lines on stdout. The rest of the buffer may still be good.
          this.onerror?.(new Error('a line on stdout is not an MCP message', { cause: error }));
        }
      }
    });
    child.stdin.on('error', () => undefined);
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
    } catch (error) {
      await this.#ended();
      throw error;
    }
    child.on('error', (error) => this.onerror?.(error));
  }

  send(message: JSONRPCMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      const stdin = this.#child?.stdin;
      if (!stdin?.writable) {
        reject(new Error('the command has ended'));
        return;
      }
      stdin.write(serializeMessage(message), (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  async close(): Promise<void> {
    const child = this.#child;
    if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      const { pid } = child;
      child.stdin?.end();
      signalGroup(pid, 'SIGTERM');
      await new Promise<void>((resolve) => {
        const kill = setTimeout(() => {
          signalGroup(pid, 'SIGKILL');
        }, STOP_GRACE_MS);
        child.once('close', () => {
          clearTimeout(kill);
          resolve();
        });
      });
    }
    await this.#ended();
  }

  async #ended(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    // What the command left running when it ended by itself.
    if (this.#child?.pid !== undefined) signalGroup(this.#child.pid, 'SIGKILL');
    this.onclose?.();
    if (this.#home !== undefined) await rm(this.#home, { recursive: true, force: true });
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is gone.
  }
}
