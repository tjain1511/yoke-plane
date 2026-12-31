import { expect } from 'vitest';
import { SECRET } from './settings.ts';

/** An MCP server of the offline stack that knows nothing of this product. It wants a bearer token. */
export const FIXTURE = 'http://marker-http:8717';
// They contain the secret that is searched for in the logs and the database afterwards.
export const TOKENS = { member: `${SECRET}-member`, member2: `${SECRET}-member2` };

/** Lets the server know both. The same for everybody who calls this, because it forgets all others. */
export async function setTokens(): Promise<void> {
  const response = await fetch(`${FIXTURE}/admin/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-token': 'synthetic-admin-token' },
    body: JSON.stringify({
      tokens: { [TOKENS.member]: { account: 'member' }, [TOKENS.member2]: { account: 'member2' } },
    }),
  });
  expect(response.ok).toBe(true);
}
