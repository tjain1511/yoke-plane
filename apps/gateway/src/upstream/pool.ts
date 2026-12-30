import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  type CallToolResult,
  ListToolsResultSchema,
  ResultSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import type { Connector } from '@yoke/db';
import { isSessionLost, ResponseTooLargeError, toUpstreamError, UpstreamError } from './errors.ts';
import { createHttpTransport } from './http.ts';
import { StdioTransport } from './stdio.ts';

/** One connector as one user calls it. */
export interface UpstreamTarget {
  connector: Pick<
    Connector,
    | 'id'
    | 'transport'
    | 'url'
    | 'command'
    | 'args'
    | 'environment'
    | 'auth'
    | 'headerName'
    | 'credentialVariable'
  >;
  userId: string;
  /** The value is what the connector is sent: for `oauth` the access token alone. */
  credential: { id: string; secretId: string; version: number; value: string } | null;
}

export interface PoolOptions {
  connectTimeoutMs: number;
  callTimeoutMs: number;
  idleMs: number;
  maxResponseBytes: number;
  allowPrivateAddresses: boolean;
}

interface Connection {
  client: Client;
  /** Rejects when an answer broke off. Never resolves. */
  broken: Promise<never>;
}
interface Entry {
  connection: Promise<Connection>;
  uses: number;
  idle: NodeJS.Timeout | undefined;
}

const MAX_TOOLS = 1_000;

/**
 * Connections to connectors. One is shared only by calls of the same user with the same version of
 * the same credential, so neither a credential nor a server's own session can cross users.
 */
export class UpstreamPool {
  readonly #options: PoolOptions;
  readonly #entries = new Map<string, Entry>();
  readonly #closing = new Set<Promise<void>>();

  constructor(options: PoolOptions) {
    this.#options = options;
  }

  /** Calls a tool once and returns the server's result as it is. Throws an `UpstreamError`. */
  callTool(
    target: UpstreamTarget,
    call: { name: string; args: Record<string, unknown> | undefined },
    signal: AbortSignal,
  ): Promise<CallToolResult> {
    const timeout = this.#options.callTimeoutMs;
    return this.#use(target, async (client) => {
      const params = { name: call.name, ...(call.args && { arguments: call.args }) };
      const request = { method: 'tools/call' as const, params };
      const result = await client.request(request, ResultSchema, { timeout, signal });
      // A command's answers pass no other check of their size.
      if (Buffer.byteLength(JSON.stringify(result)) > this.#options.maxResponseBytes) {
        throw new ResponseTooLargeError('response too large');
      }
      return result as CallToolResult;
    });
  }

  /** Every tool the server offers to this user. Throws an `UpstreamError`. */
  listTools(target: UpstreamTarget): Promise<Tool[]> {
    const timeout = this.#options.connectTimeoutMs;
    return this.#use(target, async (client) => {
      const tools: Tool[] = [];
      let cursor: string | undefined;
      do {
        const params = cursor === undefined ? {} : { cursor };
        const page = await client.request({ method: 'tools/list', params }, ListToolsResultSchema, {
          timeout,
        });
        tools.push(...page.tools);
        cursor = page.nextCursor;
        if (tools.length > MAX_TOOLS || (cursor !== undefined && page.tools.length === 0)) {
          throw new UpstreamError('the connector has too many tools', { keepsConnection: true });
        }
      } while (cursor !== undefined);
      return tools;
    });
  }

  /** How many connections are open or being opened. */
  get size(): number {
    return this.#entries.size;
  }

  async close(): Promise<void> {
    for (const [key, entry] of this.#entries) this.#drop(key, entry);
    await Promise.all(this.#closing);
  }

  async #use<T>(target: UpstreamTarget, work: (client: Client) => Promise<T>): Promise<T> {
    try {
      return await this.#attempt(target, work);
    } catch (error) {
      if (!isSessionLost(error)) throw toUpstreamError(error, target.credential?.value ?? null);
    }
    // The server did not run the request, so it may be sent again on a new session.
    try {
      return await this.#attempt(target, work);
    } catch (error) {
      throw toUpstreamError(error, target.credential?.value ?? null);
    }
  }

  async #attempt<T>(target: UpstreamTarget, work: (client: Client) => Promise<T>): Promise<T> {
    const { connector, userId, credential } = target;
    const key = [connector.id, userId, credential?.secretId, credential?.version].join(':');
    const entry = this.#entries.get(key) ?? this.#open(key, target);
    entry.uses++;
    clearTimeout(entry.idle);
    try {
      const { client, broken } = await entry.connection;
      return await Promise.race([work(client), broken]);
    } catch (error) {
      if (!toUpstreamError(error, null).keepsConnection) this.#forget(key, entry);
      throw error;
    } finally {
      entry.uses--;
      if (entry.uses === 0) {
        if (this.#entries.get(key) !== entry) this.#close(entry);
        else {
          entry.idle = setTimeout(() => {
            this.#drop(key, entry);
          }, this.#options.idleMs);
          entry.idle.unref();
        }
      }
    }
  }

  #open(key: string, target: UpstreamTarget): Entry {
    const entry: Entry = {
      connection: connect(target, this.#options, () => {
        this.#forget(key, entry);
      }),
      uses: 0,
      idle: undefined,
    };
    // Every user of the entry sees the failure; this only keeps it from counting as unhandled.
    entry.connection.catch(() => undefined);
    this.#entries.set(key, entry);
    return entry;
  }

  /** No new call uses it. Those that run finish first. */
  #forget(key: string, entry: Entry): void {
    if (this.#entries.get(key) === entry) this.#entries.delete(key);
  }
  #drop(key: string, entry: Entry): void {
    this.#forget(key, entry);
    this.#close(entry);
  }
  #close(entry: Entry): void {
    clearTimeout(entry.idle);
    const closing = entry.connection.then(
      ({ client }) => client.close(),
      () => undefined,
    );
    const done = closing
      .catch(() => undefined)
      .finally(() => {
        this.#closing.delete(done);
      });
    this.#closing.add(done);
  }
}

async function connect(
  target: UpstreamTarget,
  options: PoolOptions,
  onClosed: () => void,
): Promise<Connection> {
  let markBroken!: (error: unknown) => void;
  const broken = new Promise<never>((_resolve, reject) => {
    markBroken = reject;
  });
  broken.catch(() => undefined);
  const client = new Client({ name: 'yoke-gateway', version: '1.0.0' }, { capabilities: {} });
  client.onclose = onClosed;
  client.onerror = (error) => {
    if (error instanceof ResponseTooLargeError) markBroken(error);
  };
  const transport = createTransport(target, options, markBroken);
  try {
    await Promise.race([client.connect(transport, { timeout: options.connectTimeoutMs }), broken]);
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  return { client, broken };
}

function createTransport(
  { connector, credential }: UpstreamTarget,
  options: PoolOptions,
  onBroken: (error: unknown) => void,
): Transport {
  const { maxResponseBytes, allowPrivateAddresses: allowPrivate } = options;
  if (connector.auth !== 'none' && !credential)
    throw new Error('a connector was called without its credential');
  if (connector.transport === 'stdio') {
    if (connector.command === null) throw new Error('the connector has no command');
    const environment = { ...connector.environment };
    if (credential && connector.credentialVariable) {
      environment[connector.credentialVariable] = credential.value;
    }
    const { command, args } = connector;
    return new StdioTransport({ command, args, environment }, { maxResponseBytes });
  }
  if (connector.url === null) throw new Error('the connector has no address');
  const headers: Record<string, string> = {};
  if (credential && (connector.auth === 'bearer_token' || connector.auth === 'oauth')) {
    headers['authorization'] = `Bearer ${credential.value}`;
  }
  if (credential && connector.auth === 'static_header' && connector.headerName !== null) {
    headers[connector.headerName] = credential.value;
  }
  const limits = { allowPrivate, maxResponseBytes };
  return createHttpTransport({ url: connector.url, headers }, limits, onBroken);
}
