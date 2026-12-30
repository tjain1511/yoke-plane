/**
 * The environment for a harness or connector child process: PATH, HOME and what was declared for
 * it. Everything else in `base`, including the runtime's own token, stays out.
 */
export function cleanEnv(
  base: Readonly<Record<string, string | undefined>>,
  declared: Readonly<Record<string, string>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ['PATH', 'HOME']) {
    const value = base[name];
    if (value !== undefined) env[name] = value;
  }
  return { ...env, ...declared };
}
