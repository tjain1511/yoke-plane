import { access, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ConnectorsReported, TurnConnector } from '@yoke/contracts';
import { z } from 'zod';
import type { RenewConnector } from '../cli/connectors.ts';
import { type HomeFile, writeHomeFiles } from '../cli/home.ts';
import { readObject } from '../cli/machine-servers.ts';
import type { StartedServer } from '../cli/plugins.ts';
import type { VendorFetch } from '../vendor-limits.ts';
import { authorizationOf, parseKept } from './server-entry.ts';

const SERVER = 'yoke';
/** One directory for each server, with one file for each tool. */
export const TOOLS = '.gemini/antigravity-cli/mcp';
export const CONFIG_FILE = '.gemini/config/mcp_config.json';
/** The CLI writes the tools of a server here once it knows them, also if there are none. */
export const KNOWN_TOOLS = `${TOOLS}/${SERVER}`;
/** A person may take as long as an approval lasts, at most a week. Its own limit is three minutes. */
const CALL_SECONDS = 7 * 24 * 60 * 60;
/** It asks the gateway seven things, one after the other. A turn goes on without a gateway that is down. */
const MOST_WAIT_MS = 30_000;
const LOOK_MS = 50;

export const connectorConfig = (
  gatewayUrl: string | null,
  servers: readonly StartedServer[] = [],
  /** Of the machine and of the repository. */
  own: Readonly<Record<string, object>> = {},
): HomeFile => ({
  path: CONFIG_FILE,
  content: JSON.stringify({
    mcpServers: {
      ...Object.fromEntries(
        Object.entries(own).map(([name, server]) => [name, { ...server, timeoutSeconds: CALL_SECONDS }]),
      ),
      ...Object.fromEntries(
        servers.map(({ key, command, args }) => [key, { command, args, timeoutSeconds: CALL_SECONDS }]),
      ),
      ...(gatewayUrl !== null && { [SERVER]: { serverUrl: gatewayUrl, timeoutSeconds: CALL_SECONDS } }),
    },
  }),
});

/** What an earlier turn left would say that the tools are known before they are. */
export const forgetTools = (home: string): Promise<void> =>
  rm(join(home, TOOLS), { recursive: true, force: true });

/**
 * The CLI does not wait for the servers of its file: a message that comes too early is answered by an agent
 * without connectors.
 */
export async function toolsKnown(home: string, server: string, signal: AbortSignal): Promise<void> {
  const known = join(home, TOOLS, server);
  // One of a plugin may never start, and nobody should wait as long for that.
  const until = Date.now() + (server === SERVER ? MOST_WAIT_MS : MOST_WAIT_MS / 3);
  while (!signal.aborted && Date.now() < until) {
    try {
      await access(known);
      return;
    } catch {
      await sleep(LOOK_MS);
    }
  }
}

/** How many tools it has. Undefined: it did not start, or not in time. */
export const toolsOf = (home: string, server: string): Promise<number | undefined> =>
  readdir(join(home, TOOLS, server)).then(
    (files) => files.filter((file) => file.endsWith('.json')).length,
    () => undefined,
  );

// ------------------------------------------------------------------ Those that the harness connects to

type Missing = ConnectorsReported['missing'];

/**
 * Whether the server answers that it wants an access, or another one. The CLI does not say so. Asks for
 * nothing that a server would keep, and never elsewhere than at this address.
 */
export async function wantsAccess(
  url: string,
  headers: Record<string, string> = {},
  get: VendorFetch = fetch,
): Promise<boolean> {
  try {
    const response = await get(url, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      redirect: 'manual',
      signal: AbortSignal.timeout(WANTS_LIMIT_MS),
    });
    await response.body?.cancel();
    return response.status === 401;
  } catch {
    // The CLI finds out by itself that it cannot be reached.
    return false;
  }
}
const WANTS_LIMIT_MS = 10_000;

const refuses = ({ url, credential }: TurnConnector): Promise<boolean> =>
  wantsAccess(url, credential === null ? {} : authorizationOf(parseKept(credential).entry));

/**
 * The connectors whose servers let the person in, and why the others do not. The CLI takes an access when it
 * starts and no other one until it ends, so this is when a refused one is replaced.
 */
export async function admitted(
  connectors: readonly TurnConnector[],
  renew: RenewConnector | undefined,
): Promise<{ connectors: TurnConnector[]; missing: Missing }> {
  const missing: Missing = [];
  const all = await Promise.all(
    connectors.map(async (connector): Promise<TurnConnector[]> => {
      if (!(await refuses(connector))) return [connector];
      const { id, credential } = connector;
      if (credential === null) {
        missing.push({ id, code: 'sign_in_required', reason: 'it wants a sign-in' });
        return [];
      }
      const answer = await renew?.(connector, true).catch(() => ({
        ...{ ok: false as const, ended: false, error: 'its sign-in could not be renewed' },
      }));
      if (answer?.ok === false && !answer.ended) {
        missing.push({ id, code: 'unavailable', reason: answer.error });
        return [];
      }
      if (answer?.ok) {
        const { version, expiresAt } = answer;
        const renewed = { ...connector, credential: answer.credential, version, expiresAt };
        if (!(await refuses(renewed))) return [renewed];
      }
      missing.push({ id, code: 'sign_in_required', reason: 'its sign-in has ended' });
      return [];
    }),
  );
  return { connectors: all.flat(), missing };
}

const Config = z.looseObject({ mcpServers: z.record(z.string(), z.unknown()).default({}) });

/** Adds them to the configuration of the turn. It is deleted when the turn is over. */
export async function deliver(home: string, connectors: readonly TurnConnector[]): Promise<void> {
  if (connectors.length === 0) return;
  const { mcpServers } = Config.parse((await readObject(join(home, CONFIG_FILE), MAX_CONFIG)) ?? {});
  const added = connectors.map(({ name, url, credential }) => {
    const headers = credential === null ? undefined : authorizationOf(parseKept(credential).entry);
    return [name, { serverUrl: url, ...(headers && { headers }), timeoutSeconds: CALL_SECONDS }] as const;
  });
  const content = JSON.stringify({ mcpServers: { ...mcpServers, ...Object.fromEntries(added) } });
  await writeHomeFiles(home, [{ path: CONFIG_FILE, content }]);
}
const MAX_CONFIG = 32 * 1024 * 1024;

/** What a call says whose access ended after the CLI had started. */
export const isRefused = (error: string): boolean => /\bUnauthorized\b/.test(error);
