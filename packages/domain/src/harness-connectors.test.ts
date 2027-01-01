import { describe, expect, it } from 'vitest';
import {
  connectorToolRules,
  type HarnessConnectorPolicy,
  signInStep,
  worksUntilEnd,
} from './harness-connectors.ts';

const connector = (change: Partial<HarnessConnectorPolicy> = {}): HarnessConnectorPolicy => ({
  name: 'design',
  policy: { defaultEffect: 'ask', allowReadOnly: false, locked: false },
  tools: [
    { name: 'whoami', readOnly: true },
    { name: 'files/create', readOnly: false },
  ],
  rules: { connector: new Map(), user: new Map() },
  allowedForSession: new Set(),
  ...change,
});
const all = (effect: 'allow' | 'ask' | 'deny') => ({ server: 'design', tool: '*', effect });

describe('the rules of a connector for a harness', () => {
  it('asks about every tool, also in the auto mode', () => {
    for (const mode of ['ask', 'auto'] as const) {
      expect(connectorToolRules(connector(), mode)).toEqual([all('ask')]);
    }
  });

  it('refuses what does not only read while planning', () => {
    expect(connectorToolRules(connector(), 'plan')).toEqual([
      all('deny'),
      { server: 'design', tool: 'whoami', effect: 'ask' },
    ]);
  });

  it('has the rules of the connector, of the person and of the session', () => {
    const rules = {
      connector: new Map([['files/create', { effect: 'deny', locked: true }]] as const),
      user: new Map([['whoami', 'allow']] as const),
    };
    expect(connectorToolRules(connector({ rules, allowedForSession: new Set(['later']) }), 'ask')).toEqual([
      all('ask'),
      { server: 'design', tool: 'whoami', effect: 'allow' },
      // The name of the server, and how a harness writes it.
      { server: 'design', tool: 'files/create', effect: 'deny' },
      { server: 'design', tool: 'files_create', effect: 'deny' },
      { server: 'design', tool: 'later', effect: 'allow' },
    ]);
  });

  it('does not let an answer for the session open a lock', () => {
    const policy = { defaultEffect: 'ask', allowReadOnly: false, locked: true } as const;
    expect(connectorToolRules(connector({ policy, allowedForSession: new Set(['whoami']) }), 'auto')).toEqual(
      [all('ask')],
    );
  });
});

describe('renewing a sign-in', () => {
  const now = new Date('2026-07-01T12:00:00Z');
  const minutes = (count: number) => new Date(now.getTime() + count * 60_000);
  const state = { version: 3, expiresAt: minutes(60), renewingUntil: null, endedAt: null };

  it('happens before it ends, and when a machine cannot use what it has', () => {
    expect(signInStep(state, { now })).toBe('use');
    expect(signInStep({ ...state, expiresAt: null }, { now })).toBe('use');
    expect(signInStep({ ...state, expiresAt: minutes(4) }, { now })).toBe('renew');
    expect(signInStep(state, { now, unwanted: { version: 3, refused: true } })).toBe('renew');
    // It was renewed since.
    expect(signInStep(state, { now, unwanted: { version: 2, refused: true } })).toBe('use');
  });

  it('is done by one at a time', () => {
    const renewing = { ...state, expiresAt: minutes(1), renewingUntil: minutes(1) };
    expect(signInStep(renewing, { now })).toBe('wait');
    expect(signInStep({ ...renewing, renewingUntil: minutes(-1) }, { now })).toBe('renew');
    expect(signInStep({ ...renewing, endedAt: now }, { now })).toBe('ended');
  });

  it('can fail without harm while the access lasts', () => {
    expect(worksUntilEnd({ version: 3, expiresAt: minutes(4) }, { now })).toBe(true);
    expect(worksUntilEnd({ version: 3, expiresAt: minutes(0.2) }, { now })).toBe(false);
    const unwanted = { version: 3, refused: true };
    expect(worksUntilEnd({ version: 3, expiresAt: null }, { now, unwanted })).toBe(false);
    expect(
      worksUntilEnd(
        { version: 3, expiresAt: minutes(4) },
        { now, unwanted: { ...unwanted, refused: false } },
      ),
    ).toBe(true);
  });
});
