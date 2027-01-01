import { createHash } from 'node:crypto';
import type { RemoteServer, ServerOAuth } from '@yoke/contracts';
import { z } from 'zod';

/**
 * What Claude Code keeps of a sign-in to an MCP server: one entry of `mcpOAuth` in its file with
 * credentials. The rest of the file is its own login, which is never read here.
 */
export const CREDENTIALS_FILE = '.credentials.json';

const Entry = z.looseObject({
  serverName: z.string(),
  serverUrl: z.string(),
  accessToken: z.string().default(''),
  refreshToken: z.string().optional(),
  expiresAt: z.number().optional(),
  clientId: z.string().optional(),
  clientSecret: z.string().optional(),
  redirectUri: z.string().optional(),
  issuer: z.string().optional(),
});
export type ServerEntry = z.infer<typeof Entry>;
/** One that was kept, with its key in the file. */
const Kept = z.strictObject({ key: z.string(), entry: Entry });
export type KeptEntry = z.infer<typeof Kept>;

export const Credentials = z.looseObject({ mcpOAuth: z.record(z.string(), z.unknown()).optional() });

/**
 * The client that a sign-in belongs to. A document that describes a client has an address for an ID, and is
 * registered nowhere.
 */
export function clientOf({ clientId, clientSecret, redirectUri }: ServerEntry): ServerOAuth['client'] {
  if (!clientId || URL.canParse(clientId)) return null;
  const port = Number(URL.parse(redirectUri ?? '')?.port);
  const callbackPort = port >= 1_024 ? port : null;
  return { clientId, clientSecret: clientSecret ?? null, callbackPort };
}

/** The CLI's own: its name, and the address with everything else that is sent there. */
export const keyOf = ({ name, url }: RemoteServer): string => {
  const definition = JSON.stringify({ type: 'http', url, headers: {} });
  return `${name}|${createHash('sha256').update(definition).digest('hex').slice(0, 16)}`;
};

export const parseKept = (credential: string): KeptEntry => Kept.parse(JSON.parse(credential));
export const parseEntry = (value: unknown): ServerEntry | undefined => Entry.safeParse(value).data;

/** The entry of exactly this server, if it lets anybody in. */
export function entryOf(file: unknown, server: RemoteServer): KeptEntry | undefined {
  const key = keyOf(server);
  const entry = parseEntry(Credentials.safeParse(file).data?.mcpOAuth?.[key]);
  const isIt = entry?.serverName === server.name && entry.serverUrl === server.url;
  return isIt && entry.accessToken !== '' ? { key, entry } : undefined;
}

export const expiryOf = ({ expiresAt }: ServerEntry): Date | null =>
  expiresAt === undefined || expiresAt <= 0 ? null : new Date(expiresAt);

export const secretsOf = (credential: string): string[] =>
  Object.entries(parseKept(credential).entry).flatMap(([name, value]) =>
    /token|secret/i.test(name) && typeof value === 'string' && value !== '' ? [value] : [],
  );

/** Without everything that renews the access, also under a name that a later version has for it. */
export const accessOnly = ({ key, entry }: KeptEntry): KeptEntry => ({
  key,
  entry: Entry.parse(
    Object.fromEntries(Object.entries(entry).filter(([name]) => !/refresh|secret/i.test(name))),
  ),
});
