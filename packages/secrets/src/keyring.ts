import { createSecretKey, type KeyObject } from 'node:crypto';
import { z } from 'zod';

/** The key-encryption keys this process knows. New and rewrapped secrets use the current one. */
export interface Keyring {
  currentKeyId: string;
  /** Key objects, because logging one does not show the key. */
  keys: ReadonlyMap<string, KeyObject>;
}

interface NamedKey {
  id: string;
  key: KeyObject;
}

/** The key in compose.yaml and .env.example. Public, so it protects nothing. */
const DEVELOPMENT_KEY = createSecretKey(Buffer.from('yoke-development-only-kek-000000'));

const ENTRY = /^([a-z0-9][a-z0-9._-]{0,62}):([A-Za-z0-9+/]{43}=)$/;
const FORMAT = 'must be <key id>:<32 bytes in base64>';

/** Undefined when the text is not a key. Never put the text in an error. */
function parseKey(text: string): NamedKey | undefined {
  const [, id, encoded] = ENTRY.exec(text) ?? [];
  if (id === undefined || encoded === undefined) return undefined;
  const bytes = Buffer.from(encoded, 'base64');
  const key = createSecretKey(bytes);
  bytes.fill(0);
  return { id, key };
}

/** The variables of every service that reads secrets. Check them with `checkSecretsEnv`. */
export const secretsEnv = z.object({
  /** The current key: `<key id>:<32 bytes in base64>`. */
  YOKE_SECRETS_KEK: z.string().transform((text, context) => {
    const key = parseKey(text.trim());
    if (key) return key;
    context.addIssue(FORMAT);
    return z.NEVER;
  }),
  /** Further keys in the same form, separated by commas: earlier ones, or the next one. */
  YOKE_SECRETS_KEKS: z
    .string()
    .default('')
    .transform((text, context) => {
      const entries = text.split(',').filter((entry) => entry.trim() !== '');
      const keys = entries.map((entry) => parseKey(entry.trim()));
      if (keys.every((key) => key !== undefined)) return keys;
      context.addIssue(`every key ${FORMAT}`);
      return z.NEVER;
    }),
});
export type SecretsEnv = z.output<typeof secretsEnv>;

/** For `superRefine`: refuses the public development key elsewhere, and key IDs used twice. */
export function checkSecretsEnv(
  env: SecretsEnv & { YOKE_ENV: 'development' | 'production' },
  context: z.core.$RefinementCtx,
): void {
  const problem = (name: keyof SecretsEnv, message: string) => {
    context.addIssue({ code: 'custom', path: [name], message });
  };
  if (env.YOKE_ENV !== 'development') {
    const message = 'the development key is only allowed with YOKE_ENV=development';
    if (env.YOKE_SECRETS_KEK.key.equals(DEVELOPMENT_KEY)) problem('YOKE_SECRETS_KEK', message);
    if (env.YOKE_SECRETS_KEKS.some(({ key }) => key.equals(DEVELOPMENT_KEY))) {
      problem('YOKE_SECRETS_KEKS', message);
    }
  }
  const ids = [env.YOKE_SECRETS_KEK, ...env.YOKE_SECRETS_KEKS].map(({ id }) => id);
  if (new Set(ids).size !== ids.length) problem('YOKE_SECRETS_KEKS', 'a key ID is used twice');
}

export const keyringFrom = ({
  YOKE_SECRETS_KEK: current,
  YOKE_SECRETS_KEKS: others,
}: SecretsEnv): Keyring => ({
  currentKeyId: current.id,
  keys: new Map([current, ...others].map(({ id, key }) => [id, key])),
});
