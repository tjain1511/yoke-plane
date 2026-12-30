import type { Login } from './run-turn.ts';
import type { CliName } from './version.ts';

type SecretEnv = Readonly<Record<string, string>>;

/** `env` without the variables the adapter itself turns into a login. */
export const without = (env: SecretEnv, names: readonly string[]): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !names.includes(name)));

/** Reported before the CLI starts, because some of them otherwise wait for a browser sign-in. */
export function missingLogin({ label }: CliName, names: readonly string[]): never {
  throw new Error(`no ${label} login was provided for this turn: set ${names.join(' or ')}`);
}

export const fileLogin = (env: Record<string, string>, files: Record<string, string>): Login => ({
  env,
  files: Object.entries(files).map(([path, content]) => ({ path, content })),
});
