import { describe, expect, it } from 'vitest';
import { isTurnActive, isTurnFinished, joinOf, nextTurnStatus } from './turn.ts';

const choice = { model: 'small', reasoningEffort: null, permissionMode: 'ask' } as const;
const message = { ...choice, hurried: false };
const turn = { ...choice, status: 'running', waiting: false, stopping: false } as const;

describe('a message while a turn runs', () => {
  it('goes to the agent once it has nothing to do, or after its step when a person wants that', () => {
    expect(joinOf(message, turn)).toBe('later');
    expect(joinOf(message, { ...turn, waiting: true })).toBe('now');
    expect(joinOf({ ...message, hurried: true }, turn)).toBe('now');
    expect(joinOf({ ...message, hurried: true }, { ...turn, status: 'awaiting_approval' })).toBe('later');
  });

  it('is not held up by what runs in the background, whatever it wants', () => {
    const waiting = { ...turn, waiting: true };
    expect(joinOf({ ...message, model: 'large' }, waiting)).toBe('now');
    expect(joinOf({ ...message, permissionMode: 'plan' }, waiting)).toBe('now');
    expect(joinOf(message, { ...waiting, status: 'awaiting_approval' })).toBe('now');
    expect(joinOf(message, { ...waiting, stopping: true })).toBe('later');
  });

  it('waits with another model until the agent is done with its work', () => {
    expect(joinOf({ ...message, model: 'large', hurried: true }, turn)).toBe('later');
  });

  it('is over as a turn when it joined another', () => {
    expect(nextTurnStatus('queued', 'joined')).toEqual({ ok: true, value: 'joined' });
    expect(nextTurnStatus('running', 'joined').ok).toBe(false);
    expect([isTurnFinished('joined'), isTurnActive('joined')]).toEqual([true, false]);
  });
});
