import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { FastifyBaseLogger } from 'fastify';
import { WebSocketServer } from 'ws';
import { runtimeConnections } from '../metrics.ts';
import { RuntimeConnection, type RuntimeDeps } from './connection.ts';

const PATH = '/runtime/v1/connect';
/** One frame holds at most one harness event, and tool output can be long. */
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

/** The runtime connections this process holds, at most one per machine. */
export class RuntimeHub {
  readonly #deps: RuntimeDeps;
  readonly #log: FastifyBaseLogger;
  readonly #server = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
  });
  readonly #connections = new Set<RuntimeConnection>();
  readonly #byMachine = new Map<string, RuntimeConnection>();
  #poll: NodeJS.Timeout | undefined;
  #closing = false;

  constructor(deps: RuntimeDeps, log: FastifyBaseLogger) {
    this.#deps = deps;
    this.#log = log;
  }

  start(): void {
    this.#poll = setInterval(() => {
      this.dispatchAll();
    }, this.#deps.timings.pollMs);
  }

  /** Takes the payload of a notification on `RUNTIME_CONTROL_CHANNEL`: `<organization>:<machine>[:<about>]`. */
  controlNotified(payload: string): void {
    const [, machineId = '', about] = payload.split(':');
    const connection = this.#byMachine.get(machineId);
    if (about === 'access') connection?.openAccess();
    else if (about === 'repository') connection?.workOnRepository();
    else if (about === 'workspace') connection?.askWorkspace();
    else if (about === 'environment') connection?.syncEnvironment();
    else {
      connection?.syncEnvironment();
      connection?.dispatch({ awake: true });
    }
  }

  /** Takes the payload of a notification on `RIGHTS_CHANGES_CHANNEL`: an organization, or nothing for all. */
  rightsChanged(organizationId: string): void {
    for (const connection of this.#byMachine.values()) {
      if (organizationId === '' || connection.binding?.organizationId === organizationId) {
        connection.syncEnvironment();
      }
    }
  }

  /** Takes the payload of a notification on `RUNTIME_CONNECTIONS_CHANNEL`: `<machine>:<order>`. */
  connectionNotified(payload: string): void {
    const [machineId = '', order = ''] = payload.split(':');
    const held = this.#byMachine.get(machineId);
    if (held && /^\d+$/.test(order) && held.order < BigInt(order)) held.replace();
  }

  /** Looks for work on every connection, in case a notification was missed. */
  dispatchAll(): void {
    for (const connection of this.#byMachine.values()) {
      connection.syncEnvironment();
      connection.openAccess();
      connection.workOnRepository();
      connection.askWorkspace();
      connection.dispatch();
    }
  }

  async close(): Promise<void> {
    this.#closing = true;
    clearInterval(this.#poll);
    await Promise.all([...this.#connections].map((connection) => connection.shutdown()));
    this.#server.close();
  }

  /** Handles an upgrade request when it is a runtime's. */
  upgrade(path: string, request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    if (this.#closing || path !== PATH) return false;
    this.#server.handleUpgrade(request, socket, head, (webSocket) => {
      const connection = new RuntimeConnection(webSocket, this.#deps, this.#log, {
        onBound: (bound) => {
          this.#bind(bound);
        },
        onClosed: (ended) => {
          this.#connections.delete(ended);
          const machineId = ended.binding?.machineId;
          if (machineId !== undefined && this.#byMachine.get(machineId) === ended) {
            this.#byMachine.delete(machineId);
            runtimeConnections.dec();
          }
        },
      });
      this.#connections.add(connection);
    });
    return true;
  }

  #bind(connection: RuntimeConnection): void {
    const machineId = connection.binding?.machineId;
    if (machineId === undefined) return;
    const earlier = this.#byMachine.get(machineId);
    if (earlier) earlier.replace();
    else runtimeConnections.inc();
    this.#byMachine.set(machineId, connection);
  }
}
