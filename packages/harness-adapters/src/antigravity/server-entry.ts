import type { RemoteServer, ServerOAuth } from '@yoke/contracts';
import { z } from 'zod';

/**
 * What Antigravity keeps of a sign-in to an MCP server: one entry of its file with such sign-ins, by the
 * address of the server. Its own login is in another file.
 */
export const SIGN_INS_FILE = '.gemini/antigravity-cli/mcp_oauth_tokens.json';

const Entry = z.looseObject({
  client_id: z.string().optional(),
  client_secret: z.string().optional(),
  token: z.looseObject({
    access_token: z.string().min(1),
    token_type: z.string().optional(),
    refresh_token: z.string().optional(),
    expiry: z.string().optional(),
  }),
  token_url: z.string().optional(),
});
export type ServerEntry = z.infer<typeof Entry>;
/** One that was kept, with its key in the file. */
const Kept = z.strictObject({ url: z.string(), entry: Entry });
export type KeptEntry = z.infer<typeof Kept>;

const SignIns = z.record(z.string(), z.unknown());

export const parseKept = (credential: string): KeptEntry => Kept.parse(JSON.parse(credential));
export const parseEntry = (value: unknown): ServerEntry | undefined => Entry.safeParse(value).data;

/** The entry of the server at this address, if it lets anybody in. */
export const entryOf = (file: unknown, { url }: Pick<RemoteServer, 'url'>): ServerEntry | undefined =>
  parseEntry(SignIns.safeParse(file).data?.[url]);

export function expiryOf({ token: { expiry } }: ServerEntry): Date | null {
  const at = Date.parse(expiry ?? '');
  // The CLI writes the year 1 for one that it does not know.
  return at > 0 ? new Date(at) : null;
}

export const secretsOf = (credential: string): string[] => {
  const { client_secret: clientSecret, token } = parseKept(credential).entry;
  const names = Object.entries(token).filter(([name]) => name !== 'token_type' && /token|secret/i.test(name));
  return [clientSecret, ...names.map(([, value]) => value)].filter(
    (value): value is string => typeof value === 'string' && value !== '',
  );
};

/** The access and when it ends. Nothing with which it could be renewed. */
export const accessOnly = ({ url, entry: { token } }: KeptEntry): KeptEntry => {
  const { access_token, token_type, expiry } = token;
  return {
    url,
    entry: {
      token: {
        access_token,
        ...(token_type !== undefined && { token_type }),
        ...(expiry !== undefined && { expiry }),
      },
    },
  };
};

/**
 * The client that a sign-in belongs to. A document that describes a client has an address for an ID, and is
 * registered nowhere.
 */
export const clientOf = ({ client_id, client_secret }: ServerEntry): ServerOAuth['client'] =>
  !client_id || URL.canParse(client_id)
    ? null
    : { clientId: client_id, clientSecret: client_secret ?? null, callbackPort: null };

export const authorizationOf = ({ token }: ServerEntry): Record<string, string> => ({
  Authorization: `Bearer ${token.access_token}`,
});
