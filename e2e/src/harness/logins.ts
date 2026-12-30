import { existsSync, readFileSync } from 'node:fs';

const CODEX_FILE = '/creds/.codex/auth.json';

/** What to store for each harness. Never print these. */
export const claudeToken = process.env['CLAUDE_CODE_OAUTH_TOKEN'] ?? '';
export const codexLogin = existsSync(CODEX_FILE) ? readFileSync(CODEX_FILE, 'utf8') : null;

if (!process.env['YOKE_LIVE_BUDGET_USD'] || claudeToken === '') {
  throw new Error('needs YOKE_LIVE_BUDGET_USD and CLAUDE_CODE_OAUTH_TOKEN: use e2e/run.sh --live-harness');
}

/** Identifies the account and is no secret; Codex keeps it in its own files. */
const NOT_SECRET = 'account_id';

function longStrings(value: unknown): string[] {
  if (typeof value === 'string') return value.length >= 20 ? [value] : [];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, item]) => (key === NOT_SECRET ? [] : longStrings(item)));
}

/** Every string that must not be found anywhere, with a name that can be printed. */
export const secrets: { name: string; value: string }[] = [
  { name: 'Claude Code token', value: claudeToken },
  ...(codexLogin === null
    ? []
    : longStrings(JSON.parse(codexLogin)).map((value, index) => ({
        name: `Codex login, string ${String(index + 1)}`,
        value,
      }))),
];
