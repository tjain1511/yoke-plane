import { MachineStatus } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { nextMachineStatus } from './machine.ts';
import { err, ok } from './result.ts';
import { offersPause, planPause, planWake, type PauseRequest, type WakeRequest } from './wake.ts';

const now = new Date('2026-07-01T10:00:00Z');
const later = new Date(now.getTime() + 60_000);

describe('waking a machine without a message', () => {
  const plan = (status: MachineStatus | null, over: Partial<WakeRequest> = {}) =>
    planWake({
      sessionStatus: 'open',
      machine: status && { status, isSuperseded: false, lifetimeDeadlineAt: later },
      startNew: false,
      now,
      ...over,
    });

  it('wakes what is paused, and leaves alone what comes or runs', () => {
    const plans = Object.fromEntries(MachineStatus.options.map((status) => [status, plan(status)]));
    expect(plans).toEqual({
      requested: ok('coming'),
      provisioning: ok('coming'),
      booting: ok('coming'),
      running: ok('ready'),
      pausing: ok('wake'),
      paused: ok('wake'),
      resuming: ok('coming'),
      destroying: err('machine_gone'),
      destroyed: err('machine_gone'),
      failed: err('machine_gone'),
    });
  });

  it('starts a new one only when asked, and never instead of one with files', () => {
    for (const status of ['destroying', 'destroyed', 'failed', null] as const) {
      expect(plan(status)).toEqual(err('machine_gone'));
      expect(plan(status, { startNew: true })).toEqual(ok('start'));
    }
    expect(plan('paused', { startNew: true })).toEqual(ok('wake'));
    expect(plan('running', { startNew: true })).toEqual(ok('ready'));
  });

  it('takes one that the session gave up, or that is past its lifetime, as gone', () => {
    const givenUp = { status: 'paused', isSuperseded: true, lifetimeDeadlineAt: later } as const;
    const expired = { status: 'paused', isSuperseded: false, lifetimeDeadlineAt: now } as const;
    for (const machine of [givenUp, expired]) {
      expect(plan(null, { machine })).toEqual(err('machine_gone'));
      expect(plan(null, { machine, startNew: true })).toEqual(ok('start'));
    }
  });

  it('is refused in an archived session, whatever is asked for', () => {
    for (const startNew of [true, false]) {
      expect(plan('paused', { sessionStatus: 'archived', startNew })).toEqual(err('session_closed'));
    }
  });
});

describe('pausing a machine now', () => {
  const plan = (over: Partial<PauseRequest> = {}) =>
    planPause({
      sessionStatus: 'open',
      machine: 'running',
      working: false,
      turns: [],
      canPause: true,
      ...over,
    });

  it('takes the transition of the idle clock', () => {
    expect(plan()).toEqual(ok('pausing'));
    expect(nextMachineStatus('running', 'pause')).toEqual(nextMachineStatus('running', 'idle_deadline'));
  });
  it('has nothing to do when it is paused', () => {
    expect(plan({ machine: 'pausing' })).toEqual(ok(null));
    expect(plan({ machine: 'paused', canPause: false })).toEqual(ok(null));
  });
  it('never takes work away, and never destroys a machine instead', () => {
    expect(plan({ working: true })).toEqual(err('busy'));
    expect(plan({ turns: ['queued'] })).toEqual(err('busy'));
    expect(plan({ turns: ['completed', 'failed'] })).toEqual(ok('pausing'));
    expect(plan({ canPause: false })).toEqual(err('not_supported'));
    expect(plan({ machine: 'booting' })).toEqual(err('not_running'));
    expect(plan({ machine: null })).toEqual(err('not_running'));
    expect(plan({ sessionStatus: 'archived' })).toEqual(err('session_closed'));
  });
  it('knows what a provider offers, or that nobody knows', () => {
    expect([{ pause: 'memory' }, { pause: 'disk' }, { pause: 'none' }, {}].map(offersPause)).toEqual([
      true,
      true,
      false,
      null,
    ]);
  });
});
