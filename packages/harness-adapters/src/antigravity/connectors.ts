import { access, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { HomeFile } from '../cli/home.ts';

const SERVER = 'yoke';
export const CONFIG_FILE = '.gemini/config/mcp_config.json';
/** The CLI writes the tools of a server here once it knows them, also if there are none. */
export const KNOWN_TOOLS = `.gemini/antigravity-cli/mcp/${SERVER}`;
/** A person may take as long as an approval lasts, at most a week. Its own limit is three minutes. */
const CALL_SECONDS = 7 * 24 * 60 * 60;
/** It asks the gateway seven things, one after the other. A turn goes on without a gateway that is down. */
const MOST_WAIT_MS = 30_000;
const LOOK_MS = 50;

export const connectorConfig = (gatewayUrl: string | null): HomeFile => ({
  path: CONFIG_FILE,
  content: JSON.stringify({
    mcpServers:
      gatewayUrl === null ? {} : { [SERVER]: { serverUrl: gatewayUrl, timeoutSeconds: CALL_SECONDS } },
  }),
});

/** What an earlier turn left would say that the tools are known before they are. */
export const forgetTools = (home: string): Promise<void> =>
  rm(join(home, KNOWN_TOOLS), { recursive: true, force: true });

/**
 * The CLI does not wait for the servers of its file: a message that comes too early is answered by an agent
 * without connectors.
 */
export async function toolsKnown(home: string, signal: AbortSignal): Promise<void> {
  const known = join(home, KNOWN_TOOLS);
  const until = Date.now() + MOST_WAIT_MS;
  while (!signal.aborted && Date.now() < until) {
    try {
      await access(known);
      return;
    } catch {
      await sleep(LOOK_MS);
    }
  }
}
