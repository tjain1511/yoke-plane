// The service with the real programs in its image, through its proxy. Needs no account.
import { ServerSignInDone, ServerSignInStarted } from '@yoke/contracts';
import { OAuthMcpServer } from '@yoke/harness-adapters/testing/oauth-mcp';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { buildServer } from './server.ts';

const TOKEN = 'synthetic-sign-in-token';

const HARNESSES = ['claude-code', 'codex', 'antigravity'] as const;
it.each(HARNESSES)('signs in to a server with %s, and only where that is allowed', async (harness) => {
  const server = new OAuthMcpServer();
  const wanted = { harness, server: { name: 'designs', url: await server.start() } };
  const logs: string[] = [];
  const logger = { level: 'trace', stream: { write: (line: string) => logs.push(line) } };
  const open = buildServer({ token: TOKEN, logger, options: { allowPrivate: true } });
  const strict = buildServer({ token: TOKEN, logger, options: { allowPrivate: false } });
  const ask = async (app: typeof open, method: 'PUT' | 'POST', url: string, payload: object) => {
    const headers = { authorization: `Bearer ${TOKEN}` };
    return (await app.inject({ method, url, headers, payload })).json<unknown>();
  };
  try {
    const path = `/server-sign-ins/${randomUUID()}`;
    expect(await ask(strict, 'PUT', path, wanted)).toMatchObject({
      ...{ problem: 'refused', message: expect.stringContaining('this installation') as string },
    });
    expect(server.log).toEqual([]);

    const started = ServerSignInStarted.parse(await ask(open, 'PUT', path, wanted));
    const returnAddress = await server.agree(started.authorizationUrl);
    const { credential } = ServerSignInDone.parse(await ask(open, 'POST', path, { returnAddress }));
    const tools = await ask(open, 'POST', '/server-tools', { ...wanted, credential });
    expect(tools).toMatchObject({ tools: [{ name: 'stamp' }] });
    const renewed = await ask(open, 'POST', '/server-renewals', { ...wanted, credential });
    expect(ServerSignInDone.parse(renewed).credential).not.toBe(credential);
    expect(logs.join('')).not.toMatch(/(access|refresh|code)-[0-9a-f]{8}-/);
  } finally {
    await Promise.all([open.close(), strict.close()]);
    server.stop();
  }
});
