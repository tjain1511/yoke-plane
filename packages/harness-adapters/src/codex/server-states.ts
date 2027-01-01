import type { MachineServer } from '@yoke/contracts';
import { z } from 'zod';
import { type ConnectorState, ConnectorWatch, type ConnectorWatchOptions } from '../cli/connectors.ts';
import type { JsonObject } from '../cli/json-lines.ts';
import { plainProblem } from '../cli/machine-servers.ts';

/** How long a turn waits for servers before it tells of them. One that answers later is told of then. */
const SETTLED_WITHIN_MS = 5_000;

const Row = z.object({
  name: z.string(),
  runtimeStatus: z.string().nullish(),
  authStatus: z.string().nullish(),
  tools: z.record(z.string(), z.unknown()).default({}),
  toolsError: z.string().nullish(),
});
type Row = z.infer<typeof Row>;
const List = z.object({ data: z.array(Row) });

/** Without the names of Codex's own types, and what it says in front of every problem. */
const problemOf = ({ toolsError }: Row): string =>
  plainProblem(
    (toolsError ?? '')
      .replace(/Transport \[[^\]]*\] error: /g, '')
      .replace(/^MCP startup failed: /, '')
      .replace(/^handshaking with MCP server failed: /, ''),
  );

function stateOf(row: Row | undefined): ConnectorState {
  if (!row) return { state: 'failed', problem: 'Codex does not know it' };
  const { runtimeStatus, authStatus, toolsError } = row;
  if (runtimeStatus === 'connected' && !toolsError) return { state: 'connected' };
  // An access that the server refuses later does not end the connection, but there are no tools any more.
  const isRefused = runtimeStatus === 'authenticationRequired' || authStatus === 'notLoggedIn';
  if (isRefused && authStatus === 'bearerToken') {
    return { state: 'failed', problem: 'the server does not take its token' };
  }
  return isRefused ? { state: 'refused' } : { state: 'failed', problem: problemOf(row) };
}

function withState(server: MachineServer, row: Row | undefined): MachineServer {
  const now = stateOf(row);
  switch (now.state) {
    case 'connected':
      return { ...server, state: 'connected', tools: Object.keys(row?.tools ?? {}).length };
    case 'refused':
      return { ...server, state: 'needs_sign_in' };
    case 'failed':
      return { ...server, state: 'failed', problem: now.problem || null };
    case 'pending':
      return server;
  }
}

export interface ServersOfTurn {
  /** The servers that people added and those of the repository. Those that are `new` are used. */
  servers: readonly MachineServer[];
  /** What Codex connects to with the access of the person. */
  connectors: Pick<ConnectorWatchOptions, 'connectors' | 'renew' | 'write'>;
  /** Called with how `servers` are in this turn, and again when that changes. */
  report: (servers: MachineServer[]) => Promise<void>;
}

/** Follows the MCP servers of a turn that are not those of the gateway and of plugins. */
export class ServerStates {
  readonly #request: (method: string, params?: JsonObject) => Promise<unknown>;
  readonly #background: (work: () => Promise<void>) => void;
  readonly #report: ServersOfTurn['report'];
  readonly #watch: ConnectorWatch;
  readonly #connectors: readonly string[];
  #servers: MachineServer[];
  #threadId = '';
  #reloaded: Promise<unknown> = Promise.resolve();
  #reported: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(
    { servers, connectors, report }: ServersOfTurn,
    {
      request,
      background,
      missing,
    }: {
      request: (method: string, params?: JsonObject) => Promise<unknown>;
      background: (work: () => Promise<void>) => void;
      /** Which connectors Codex cannot connect to. */
      missing: ConnectorWatchOptions['report'];
    },
  ) {
    this.#request = request;
    this.#background = background;
    this.#report = report;
    this.#servers = [...servers];
    this.#connectors = connectors.connectors.map(({ name }) => name);
    this.#watch = new ConnectorWatch({
      ...connectors,
      report: missing,
      background,
      look: () => {
        background(() => this.#look());
      },
      // Codex then reads the file with credentials anew, and connects again to those that are not connected.
      reconnect: () => {
        this.#reloaded = request('config/mcpServer/reload').catch(() => undefined);
      },
    });
  }

  /** Codex starts the servers by itself now. */
  opened(threadId: string): void {
    this.#threadId = threadId;
    this.#watch.start();
    const used = this.#servers.filter(({ state }) => state === 'new');
    if (used.length === 0) {
      this.#tell();
      return;
    }
    this.#timer = setTimeout(() => {
      this.#tell();
    }, SETTLED_WITHIN_MS);
    let waiting = used.length;
    for (const server of used) {
      this.#background(async () => {
        const now = withState(server, await this.#rowOf(server.name));
        this.#servers = this.#servers.map((one) => (one === server ? now : one));
        if (--waiting === 0 || this.#reported) this.#tell();
      });
    }
  }

  /** A call failed, which may be because the server does not know the person any more. */
  toolFailed(name: string): void {
    this.#watch.toolFailed(name);
  }

  /** Before the turn ends: what is known, when nothing was told yet. Undefined: there is nothing to wait for. */
  settle(): Promise<void> | undefined {
    if (this.#reported) return undefined;
    this.#tell();
    return this.#reported;
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#watch.close();
  }

  #tell(): void {
    clearTimeout(this.#timer);
    const before = this.#reported ?? Promise.resolve();
    const servers = this.#servers;
    this.#reported = before.then(() => this.#report(servers));
    this.#background(() => this.#reported ?? Promise.resolve());
  }

  /** Comes back once Codex has connected to it, or has given up. */
  async #rowOf(serverName: string): Promise<Row | undefined> {
    const params = { threadId: this.#threadId, serverName, detail: 'toolsAndAuthOnly' };
    const answer = List.safeParse(await this.#request('mcpServerStatus/list', params).catch(() => undefined));
    return answer.data?.data.find(({ name }) => name === serverName);
  }

  async #look(): Promise<void> {
    await this.#reloaded;
    const rows = this.#connectors.map(async (name) => [name, stateOf(await this.#rowOf(name))] as const);
    this.#watch.seen(new Map(await Promise.all(rows)));
  }
}
