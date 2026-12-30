import { expect, it } from 'vitest';
import { afterAwsAnswer, awsTokenIsDue } from './aws-sign-ins.ts';

const now = new Date('2026-01-01T00:00:00Z');
const in10Minutes = new Date(now.getTime() + 600_000);
const pending = { pollSeconds: 5, codeExpiresAt: in10Minutes };

it('waits for the person, slower when AWS asks for it, until the code ends', () => {
  expect(afterAwsAnswer(pending, { type: 'waiting' }, now)).toEqual({
    status: 'pending',
    pollSeconds: 5,
    problem: null,
  });
  expect(afterAwsAnswer(pending, { type: 'slow_down' }, now).pollSeconds).toBe(10);
  expect(afterAwsAnswer(pending, { type: 'waiting' }, in10Minutes)).toMatchObject({
    status: 'ended',
    problem: 'nobody confirmed the code in time',
  });
  // Confirmed in the last second.
  expect(afterAwsAnswer(pending, { type: 'signed_in' }, in10Minutes).status).toBe('signed_in');
  expect(afterAwsAnswer(pending, { type: 'refused', problem: 'no' }, now)).toMatchObject({
    status: 'ended',
    problem: 'no',
  });
});

it('replaces a token before it ends', () => {
  expect(awsTokenIsDue(in10Minutes, now)).toBe(false);
  expect(awsTokenIsDue(in10Minutes, new Date(now.getTime() + 300_000))).toBe(true);
});
