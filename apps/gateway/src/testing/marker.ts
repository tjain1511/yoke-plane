import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/** An MCP server that knows nothing of this product. */
export const MARKER_SERVER = fileURLToPath(
  new URL('../../../../packages/testing/fixtures/marker-mcp.mjs', import.meta.url),
);
const ADMIN_TOKEN = 'synthetic-admin-token';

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
  const child = spawn(process.execPath, [MARKER_SERVER], {
    env: {
      // The system gives it one that nobody else can take, and it says which.
      PORT: '0',
      MARKER_SERVER_ID: serverId,
      MARKER_ADMIN_TOKEN: ADMIN_TOKEN,
      ...(auth && { MARKER_AUTH: '1' }),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let port: string | undefined;
  // What it says after that is read too, so that it never waits for a reader.
  const lines = createInterface({ input: child.stderr });
  await new Promise<void>((resolve, reject) => {
    lines.on('line', (line) => {
      port ??= / listening on (\d+)$/.exec(line)?.[1];
      if (port !== undefined) resolve();
    });
    lines.once('close', () => {
      reject(new Error('the marker server ended before it listened'));
    });
  });
  const base = `http://127.0.0.1:${String(port)}`;
  const health = async () => (await (await fetch(`${base}/healthz`)).json()) as { calls: number };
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
