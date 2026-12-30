import { listIdentityKeys } from '@yoke/db';
import { createMigratedDatabase, type MigratedDatabase } from '@yoke/db/testing';
import { systemClock } from '@yoke/domain';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createIdentityIssuer } from './identity.ts';
import { testKey, testKeyring } from './testing.ts';

let db: MigratedDatabase;
beforeAll(async () => {
  db = await createMigratedDatabase();
});
afterAll(() => db.drop());

it('keeps one key pair for every process, also after a new key-encryption key', async () => {
  const [old, next] = [testKey('old'), testKey('new')];
  const issuer = (...keys: [string, ...string[]]) =>
    createIdentityIssuer({
      db: db.app,
      keyring: testKeyring(...keys),
      clock: systemClock,
      issuer: 'https://yoke.example.test',
    });
  const token = { subject: 'a', audience: 'b', claims: { sub: 'somebody else', more: 1 } };
  const [first, second] = [issuer(old), issuer(old)];
  // Both begin at once, so one of them finds that the other is making it.
  const [keys, same] = await Promise.all([first.publicKeys(), second.publicKeys()]);
  expect(keys).toHaveLength(1);
  expect(same).toEqual(keys);
  const [, body = ''] = (await first.issue(token)).split('.');
  expect(JSON.parse(Buffer.from(body, 'base64url').toString())).toMatchObject({
    sub: 'a',
    aud: 'b',
    more: 1,
  });

  await issuer(next, old).rewrap();
  expect((await listIdentityKeys(db.app)).map(({ sealed }) => sealed.keyId)).toEqual(['new']);
  const after = issuer(next);
  await expect(after.issue(token)).resolves.toMatch(/^ey/);
  expect(await after.publicKeys()).toEqual(keys);
  await expect(issuer(old).issue(token)).rejects.toThrow();
});
