import { type ApiToken, findApiToken, getApiToken, takeRateLimit, touchApiToken, withTenant } from '@yoke/db';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError } from '../http/errors.ts';
import { loadSettings } from '../settings.ts';

export type TokenDeps = Pick<ApiDependencies, 'db' | 'clock' | 'config'>;

const invalid = () => new ApiError('unauthenticated', 'the API token is unknown, expired or revoked');

/** `rate_limited` with the header that says when to come back. */
export const rateLimited = (what: string, retryAfterSeconds: number): ApiError =>
  new ApiError('rate_limited', `too many requests ${what}`, { details: { retryAfterSeconds } });

/** The token as it is now, or undefined when it no longer works. For streams that stay open. */
export async function currentApiToken(
  { db, clock, config }: TokenDeps,
  raw: string,
): Promise<ApiToken | undefined> {
  const found = await findApiToken(db, { token: raw, now: clock.now() });
  if (!found) return undefined;
  return withTenant(db, found, async (trx) => {
    const token = await getApiToken(trx, found, found.tokenId);
    if (!token) return undefined;
    const settings = await loadSettings(trx, found, config, { userId: token.user.id });
    return settings['api.tokensEnabled'].value ? token : undefined;
  });
}

/** Checks the token of a request and counts the request against its limits. */
export async function authenticateToken(deps: TokenDeps, raw: string): Promise<ApiToken> {
  const { db, clock, config } = deps;
  const token = await currentApiToken(deps, raw);
  if (!token) throw invalid();
  const now = clock.now();
  const limits = [
    [`token:${token.id}`, config.YOKE_API_TOKEN_RATE_PER_MINUTE, 'with this token'],
    ['tokens', config.YOKE_API_ORGANIZATION_RATE_PER_MINUTE, 'with the tokens of this organization'],
  ] as const;
  for (const [bucket, perMinute, what] of limits) {
    const taken = await withTenant(db, token, (trx) => takeRateLimit(trx, token, { bucket, perMinute, now }));
    if (!taken.allowed) throw rateLimited(what, taken.retryAfterSeconds);
  }
  await withTenant(db, token, (trx) => touchApiToken(trx, token, { tokenId: token.id, now }));
  return token;
}
