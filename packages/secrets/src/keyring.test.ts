import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { checkSecretsEnv, keyringFrom, secretsEnv } from './keyring.ts';
import { testKey } from './testing.ts';

const Env = secretsEnv
  .extend({ YOKE_ENV: z.enum(['development', 'production']).default('production') })
  .superRefine(checkSecretsEnv);
const DEVELOPMENT = 'dev-only:eW9rZS1kZXZlbG9wbWVudC1vbmx5LWtlay0wMDAwMDA=';

/** The names of the variables that were refused. The values must not be in the error. */
function refused(env: Record<string, string>): string[] {
  const { error } = Env.safeParse(env);
  for (const value of Object.values(env)) {
    if (value.length > 12) expect(JSON.stringify(error ?? null)).not.toContain(value);
  }
  return error?.issues.map(({ path }) => path.join('.')) ?? [];
}

describe('keyring from the environment', () => {
  it('holds the current key and the others, and does not show them', () => {
    const [current, previous] = [testKey('k2'), testKey('k1')];
    const env = Env.parse({ YOKE_SECRETS_KEK: current, YOKE_SECRETS_KEKS: ` ${previous}, ` });
    const keyring = keyringFrom(env);
    expect(keyring.currentKeyId).toBe('k2');
    expect([...keyring.keys.keys()]).toEqual(['k2', 'k1']);
    const shown = JSON.stringify(env) + inspect(env, { depth: 9 }) + inspect(keyring, { depth: 9 });
    expect(shown).not.toContain(current.split(':')[1]);
  });

  it('needs a key', () => {
    expect(refused({})).toEqual(['YOKE_SECRETS_KEK']);
  });

  it.each(['no-id', 'k1:c2hvcnQ=', `k1:${'!'.repeat(43)}=`])('refuses a malformed key', (key) => {
    expect(refused({ YOKE_SECRETS_KEK: key })).toEqual(['YOKE_SECRETS_KEK']);
    expect(refused({ YOKE_SECRETS_KEK: testKey('a'), YOKE_SECRETS_KEKS: key })).toEqual([
      'YOKE_SECRETS_KEKS',
    ]);
  });

  it('accepts the public development key in development only, whatever it is called', () => {
    const renamed = DEVELOPMENT.replace('dev-only', 'prod-2027');
    expect(refused({ YOKE_SECRETS_KEK: DEVELOPMENT, YOKE_ENV: 'development' })).toEqual([]);
    expect(refused({ YOKE_SECRETS_KEK: DEVELOPMENT })).toEqual(['YOKE_SECRETS_KEK']);
    expect(refused({ YOKE_SECRETS_KEK: renamed })).toEqual(['YOKE_SECRETS_KEK']);
    expect(refused({ YOKE_SECRETS_KEK: testKey('a'), YOKE_SECRETS_KEKS: renamed })).toEqual([
      'YOKE_SECRETS_KEKS',
    ]);
  });

  it('refuses a key ID that is used twice', () => {
    expect(refused({ YOKE_SECRETS_KEK: testKey('a'), YOKE_SECRETS_KEKS: testKey('a') })).toEqual([
      'YOKE_SECRETS_KEKS',
    ]);
  });
});
