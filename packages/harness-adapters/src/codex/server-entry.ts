import { createHash } from 'node:crypto';
import type { RemoteServer, ServerOAuth } from '@yoke/contracts';
import { z } from 'zod';

/**
 * What Codex keeps of a sign-in to an MCP server: one entry of its file with credentials. Its own login is in
 * another file, which is never read here.
 */
export const CREDENTIALS_FILE = '.credentials.json';

const Entry = z.looseObject({
  server_name: z.string(),
  server_url: z.string(),
  access_token: z.string().nullish(),
  refresh_token: z.string().nullish(),
  expires_at: z.number().nullish(),
  client_id: z.string().nullish(),
  issuer: z.string().nullish(),
});
export type ServerEntry = z.infer<typeof Entry>;
/**
 * One that was kept, with its key in the file. Codex reads the secret and the port of a client from its
 * configuration, not from the entry, and needs the secret to renew.
 */
const Kept = z.strictObject({
  key: z.string(),
  entry: Entry,
  client: z
    .strictObject({ clientSecret: z.string().nullable(), callbackPort: z.number().nullable() })
    .optional(),
});
export type KeptEntry = z.infer<typeof Kept>;

const Credentials = z.record(z.string(), z.unknown());
export type Credentials = z.infer<typeof Credentials>;
export const asCredentials = (file: unknown): Credentials => Credentials.safeParse(file).data ?? {};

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
  const entry = parseEntry(asCredentials(file)[key]);
  const isIt = entry?.server_name === server.name && entry.server_url === server.url;
  return isIt && entry.access_token ? { key, entry } : undefined;
}

export const expiryOf = ({ expires_at: expiresAt }: ServerEntry): Date | null =>
  typeof expiresAt === 'number' && expiresAt > 0 ? new Date(expiresAt) : null;

export function secretsOf(credential: string): string[] {
  const { entry, client } = parseKept(credential);
  const ofEntry = Object.entries(entry).flatMap(([name, value]) =>
    /token|secret/i.test(name) && typeof value === 'string' && value !== '' ? [value] : [],
  );
  return [...ofEntry, ...(client?.clientSecret ? [client.clientSecret] : [])];
}

/** A document that describes a client has an address for an ID, and is registered nowhere. */
export function clientOf({ entry, client }: KeptEntry): ServerOAuth['client'] {
  const { client_id: clientId } = entry;
  if (!clientId || URL.canParse(clientId)) return null;
  return { clientId, clientSecret: client?.clientSecret ?? null, callbackPort: client?.callbackPort ?? null };
}

/** Codex ends its redirect address with a digest of the server's, which keeps the answers of two apart. */
export const callbackPathOf = ({ url }: RemoteServer): string =>
  `/callback/${createHash('sha256').update(url).digest('base64url').slice(0, 12)}`;

/** Without the client, and everything that renews the access, also under a name that a later version has for it. */
export const accessOnly = ({ key, entry }: KeptEntry): KeptEntry => ({
  key,
  entry: Entry.parse(
    Object.fromEntries(Object.entries(entry).filter(([name]) => !/refresh|secret/i.test(name))),
  ),
});
