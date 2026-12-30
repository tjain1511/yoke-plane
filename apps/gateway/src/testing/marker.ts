import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

/** An MCP server that knows nothing of this product. */
export const MARKER_SERVER = fileURLToPath(
  new URL('../../../../packages/testing/fixtures/marker-mcp.mjs', import.meta.url),
);
const ADMIN_TOKEN = 'synthetic-admin-token';

/** Free a moment ago, which is good enough for a test in a container of its own. */
export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');
  return port;
}

export interface MarkerServer {
  /** Its MCP endpoint. */
  url: string;
  /** Which account each token belongs to. Others are refused. */
  setTokens: (accounts: Record<string, string>) => Promise<void>;
  setTools: (tools: string[]) => Promise<void>;
  /** How many tool calls really arrived. */
  calls: () => Promise<number>;
  stop: () => Promise<void>;
}

/** Starts the marker server over HTTP. With `auth` its tool `whoami_marker` names the account. */
export async function startMarker({
  serverId,
  auth,
}: {
  serverId: string;
  auth: boolean;
}): Promise<MarkerServer> {
  const port = await freePort();
  const child = spawn(process.execPath, [MARKER_SERVER], {
    env: {
      PORT: String(port),
      MARKER_SERVER_ID: serverId,
      MARKER_ADMIN_TOKEN: ADMIN_TOKEN,
      ...(auth && { MARKER_AUTH: '1' }),
    },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${String(port)}`;
  const health = async () => (await (await fetch(`${base}/healthz`)).json()) as { calls: number };
  for (let attempt = 0; ; attempt++) {
    try {
      await health();
      break;
    } catch (error) {
      if (attempt === 200) throw error;
      await sleep(25);
    }
  }
  const administer = async (path: string, body: object) => {
    const headers = { 'content-type': 'application/json', 'x-admin-token': ADMIN_TOKEN };
    const response = await fetch(`${base}/admin/${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`marker server refused ${path}`);
  };
  return {
    url: `${base}/mcp`,
    setTokens: (accounts) =>
      administer('tokens', {
        tokens: Object.fromEntries(Object.entries(accounts).map(([token, account]) => [token, { account }])),
      }),
    setTools: (tools) => administer('tools', { tools }),
    calls: async () => (await health()).calls,
    stop: async () => {
      if (child.exitCode !== null) return;
      child.kill('SIGKILL');
      await once(child, 'exit');
    },
  };
}
