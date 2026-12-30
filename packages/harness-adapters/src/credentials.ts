import type { HarnessAccountMode, HarnessKind } from '@yoke/contracts';
import { loginEmail } from './antigravity/login-file.ts';

/** The variable of `secretEnv` in which each adapter expects each kind of login. See the README. */
const VARIABLES: Record<HarnessKind, Partial<Record<HarnessAccountMode, string>>> = {
  fake: { api_key: 'FAKE_API_KEY', subscription_stored: 'FAKE_SUBSCRIPTION_TOKEN' },
  'claude-code': { api_key: 'ANTHROPIC_API_KEY', subscription_stored: 'CLAUDE_CODE_OAUTH_TOKEN' },
  codex: { api_key: 'OPENAI_API_KEY', subscription_stored: 'YOKE_CODEX_AUTH_JSON' },
  antigravity: { api_key: 'GEMINI_API_KEY', subscription_stored: 'YOKE_AGY_TOKEN' },
};

/** Logins that are the content of a file. All others are one word. */
const FILES: ReadonlySet<string> = new Set(['YOKE_CODEX_AUTH_JSON', 'YOKE_AGY_TOKEN']);

/** Every variable that signs a harness in. */
export const loginVariables = (harness: HarnessKind): string[] => Object.values(VARIABLES[harness]);

/** What a turn needs in `secretEnv` to use this credential. Throws for a mode the harness lacks. */
export function secretEnvFor(
  harness: HarnessKind,
  mode: HarnessAccountMode,
  credential: string,
): Record<string, string> {
  const variable = VARIABLES[harness][mode];
  if (variable === undefined) throw new Error(`the ${harness} harness has no login of kind ${mode}`);
  return { [variable]: credential };
}

/** Why text cannot be this credential, or null. Finds mistakes in pasting, not wrong keys. */
export function credentialProblem(
  harness: HarnessKind,
  mode: HarnessAccountMode,
  credential: string,
): string | null {
  const variable = VARIABLES[harness][mode];
  if (variable === undefined) return `the ${harness} harness has no login of kind ${mode}`;
  if (!FILES.has(variable)) {
    return /\s/.test(credential) ? 'must be a single key or token without spaces' : null;
  }
  if (variable === 'YOKE_CODEX_AUTH_JSON' && !isJsonObject(credential)) {
    return 'must be the whole content of ~/.codex/auth.json';
  }
  if (variable === 'YOKE_AGY_TOKEN' && !isJsonObject(credential)) {
    return 'must be the whole content of ~/.gemini/antigravity-cli/antigravity-oauth-token-unified';
  }
  return null;
}

/** Whose login a stored subscription is at its vendor, if it says so. */
export const credentialEmail = (harness: HarnessKind, credential: string): string | null =>
  harness === 'antigravity' ? loginEmail(credential) : null;

function isJsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}
