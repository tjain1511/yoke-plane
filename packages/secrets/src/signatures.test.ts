import { describe, expect, it } from 'vitest';
import { newSigningSecret, signBody, signGithubBody, verifySignature } from './signatures.ts';

const now = new Date('2026-01-01T12:00:00Z');
const later = (seconds: number) => new Date(now.getTime() + seconds * 1000);
const body = Buffer.from('{"a":1}');
const secret = 'synthetic-signing-secret';

describe('signatures', () => {
  const check = (header: unknown, extra: Partial<Parameters<typeof verifySignature>[1]> = {}) => {
    const result = verifySignature('yoke_v1', { header, body, secrets: [secret], now, ...extra });
    return result.ok || result.reason;
  };

  it('match a known value, so that other implementations can be checked against it', () => {
    // printf '1767268800.{"a":1}' | openssl dgst -sha256 -hmac synthetic-signing-secret
    expect(signBody(secret, body, now)).toMatch(/^t=1767268800,v1=[0-9a-f]{64}$/);
    // The example in GitHub's documentation.
    expect(signGithubBody("It's a Secret to Everybody", 'Hello, World!')).toBe(
      'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17',
    );
  });

  it('prove the body and the time', () => {
    const header = signBody(secret, body, now);
    expect(check(header)).toBe(true);
    expect(check(header, { body: Buffer.from('{"a":2}') })).toBe('wrong');
    expect(check(header.replace('t=17', 't=18'))).toBe('wrong');
    expect(check(signBody('another-signing-secret', body, now))).toBe('wrong');
    for (const seconds of [300, -300]) expect(check(header, { now: later(seconds) })).toBe(true);
    for (const seconds of [301, -301]) expect(check(header, { now: later(seconds) })).toBe('stale');
  });

  it('are refused when missing or malformed', () => {
    for (const header of [undefined, '', ['t=1', 'v1=2']]) expect(check(header)).toBe('missing');
    for (const header of ['v1=00', 't=1,v1=zz', `t=1,v1=${'0'.repeat(63)}`, signGithubBody(secret, body)]) {
      expect(check(header)).toBe('malformed');
    }
  });

  it('accept any of the secrets that are valid now', () => {
    const header = signBody(secret, body, now);
    expect(check(header, { secrets: ['the-new-signing-secret', secret] })).toBe(true);
    expect(check(header, { secrets: [] })).toBe('wrong');
  });

  it('work in the way of GitHub, which signs no time', () => {
    const header = signGithubBody(secret, body);
    const github = (extra: object = {}) =>
      verifySignature('github', { header, body, secrets: [secret], now, ...extra });
    expect(github().ok).toBe(true);
    expect(github({ now: later(1e6) })).toEqual(github());
    expect(github({ body: Buffer.from('x') }).ok).toBe(false);
    expect(github({ header: signBody(secret, body, now) })).toEqual({ ok: false, reason: 'malformed' });
  });

  it('are made with secrets nobody can guess', () => {
    expect(newSigningSecret()).toMatch(/^whsec_[\w-]{43}$/);
    expect(newSigningSecret()).not.toBe(newSigningSecret());
  });
});
