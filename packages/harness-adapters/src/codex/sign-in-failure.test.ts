import { expect, it } from 'vitest';
import { callbackPathOf, clientOf, secretsOf } from './server-entry.ts';
import { startFailure } from './sign-in-failure.ts';

const REGISTRATION = 'Error: Registration failed: Dynamic registration failed: Registration failed:';

/** As Codex 0.179.0 wrote it, with stand-ins for the servers. */
it.each([
  {
    ...{ output: `${REGISTRATION} Dynamic client registration not supported`, problem: 'client_required' },
    message: /lets no program register itself/,
  },
  { output: `${REGISTRATION} HTTP 403 Forbidden`, problem: 'refused', message: /status 403/ },
  { output: 'Error: Address already in use (os error 98)', problem: 'unavailable', message: /callback port/ },
  { output: 'Error: something else', problem: 'unavailable', message: /does not say why/ },
])('$output', ({ output, problem, message }) => {
  const failed = startFailure(output, { isBlocked: false });
  expect(failed).toMatchObject({ problem, message: expect.stringMatching(message) as string });
  expect(startFailure(output, { isBlocked: true }).message).toContain('this installation');
});

it('has the redirect address that Codex gives a server', () => {
  const server = { name: 'designs', url: 'http://127.0.0.1:46679/mcp' };
  expect(callbackPathOf(server)).toBe('/callback/eN395JHVbs57');
});

it('keeps the secret of a client beside the entry, which has none', () => {
  const entry = { server_name: 'designs', server_url: 'https://designs.example.test/mcp', client_id: 'own' };
  const client = { clientSecret: 'synthetic-client-secret', callbackPort: 28_431 };
  const kept = { key: 'designs|0', entry, client };
  expect(clientOf(kept)).toEqual({ clientId: 'own', ...client });
  expect(secretsOf(JSON.stringify(kept))).toEqual(['synthetic-client-secret']);
});
