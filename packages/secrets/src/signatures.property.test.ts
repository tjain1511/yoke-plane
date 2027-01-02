import { fc } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { signBody, SIGNATURE_WINDOW_SECONDS, signGithubBody, verifySignature } from './signatures.ts';

const secret = fc.string({ minLength: 1 });
const body = fc.uint8Array();
const now = fc.integer({ min: 0, max: 4_000_000_000 }).map((seconds) => new Date(seconds * 1000));

it('a signature counts for its body, one of the secrets and the time around it, and for nothing else', () => {
  fc.assert(
    fc.property(
      body,
      body,
      secret,
      fc.array(secret),
      now,
      fc.integer({ min: -400, max: 400 }),
      (body, other, secret, others, now, late) => {
        const header = signBody(secret, body, now);
        const then = new Date(now.getTime() + late * 1000);
        const check = (change: { body?: Uint8Array; secrets?: string[] }) =>
          verifySignature('yoke_v1', { header, body, secrets: [...others, secret], now: then, ...change });
        expect(check({})).toMatchObject(
          Math.abs(late) <= SIGNATURE_WINDOW_SECONDS ? { ok: true } : { ok: false, reason: 'stale' },
        );
        if (!Buffer.from(other).equals(Buffer.from(body))) expect(check({ body: other }).ok).toBe(false);
        expect(check({ secrets: others.filter((one) => one !== secret) }).ok).toBe(false);
      },
    ),
  );
});

it('no header makes the check fail with an error', () => {
  const header = fc.oneof(
    fc.anything(),
    fc.string(),
    fc
      .tuple(fc.nat(), fc.stringMatching(/^[0-9a-fA-F]{62,66}$/))
      .map(([time, hex]) => `t=${String(time)},v1=${hex}`),
  );
  fc.assert(
    fc.property(header, body, fc.array(secret), now, (header, body, secrets, now) => {
      for (const scheme of ['yoke_v1', 'github'] as const) {
        const right = scheme === 'github' && secrets.some((one) => signGithubBody(one, body) === header);
        expect(verifySignature(scheme, { header, body, secrets, now }).ok).toBe(right);
      }
    }),
  );
});
