import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';

const SERVER = join(import.meta.dirname, '../../../testing/fixtures/marker-mcp.mjs');
const Health = z.object({ calls: z.number() });

/** The marker MCP fixture over HTTP, standing in for the connector gateway. */
export class MarkerServer {
  readonly url: string;
  readonly #health: string;
  readonly #child: ChildProcess;

  private constructor(port: number) {
    this.url = `http://127.0.0.1:${String(port)}/mcp`;
    this.#health = `http://127.0.0.1:${String(port)}/healthz`;
    const env = { PATH: process.env['PATH'], PORT: String(port), MARKER_SERVER_ID: 'http-a' };
    this.#child = spawn(process.execPath, [SERVER], { env, stdio: 'ignore' });
  }

  static async start(port: number): Promise<MarkerServer> {
    const server = new MarkerServer(port);
    for (let attempt = 0; attempt < 50; attempt++) {
      if ((await server.calls().catch(() => undefined)) !== undefined) return server;
      await sleep(100);
    }
    server.stop();
    throw new Error('the marker server did not start');
  }

  /** How many tool calls really reached the server. */
  async calls(): Promise<number> {
    return Health.parse(await (await fetch(this.#health)).json()).calls;
  }

  stop(): void {
    this.#child.kill();
  }
}
