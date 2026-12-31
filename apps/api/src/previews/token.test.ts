import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openPreview, type PreviewClaims, sealPreview } from './token.ts';

const id = (number: number) => `00000000-0000-4000-8000-00000000000${String(number)}`;
const now = new Date('2026-01-01T12:00:00.000Z');
const claims: PreviewClaims = {
  ...{ organizationId: id(1), sessionId: id(2), userId: id(3), webSessionId: id(4) },
  target: { kind: 'file', path: 'site/index.html', commit: null },
  expiresAt: '2026-01-01T12:15:00.000Z',
};
const key = randomBytes(32);

describe('the token of a preview', () => {
  it('comes back as it was, until its time is over', () => {
    const token = sealPreview(key, claims);
    expect(openPreview(key, token, now)).toEqual(claims);
    expect(openPreview(key, token, new Date(claims.expiresAt))).toBeUndefined();
  });

  it('says nothing about what it is for, and is never the same', () => {
    const token = sealPreview(key, claims);
    const seen = Buffer.from(token, 'base64url').toString('latin1');
    expect(seen).not.toContain('index.html');
    expect(seen).not.toContain(claims.userId);
    expect(sealPreview(key, claims)).not.toBe(token);
  });

  it('is refused when anything in it was changed, or another key made it', () => {
    const token = sealPreview(key, claims);
    const bytes = Buffer.from(token, 'base64url');
    for (const at of [0, 12, bytes.length - 1]) {
      const changed = Buffer.from(bytes);
      changed[at] = (changed[at] ?? 0) ^ 1;
      expect(openPreview(key, changed.toString('base64url'), now)).toBeUndefined();
    }
    expect(openPreview(randomBytes(32), token, now)).toBeUndefined();
    expect(openPreview(key, '', now)).toBeUndefined();
    expect(openPreview(key, 'x'.repeat(200), now)).toBeUndefined();
  });
});
