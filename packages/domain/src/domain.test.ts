import { MachineStatus } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import {
  can,
  canAccessSession,
  countsAsActivity,
  dueAction,
  isRuntimeLost,
  nextMachineStatus,
  nextTurnStatus,
  profileState,
  providerBackstopSeconds,
  sessionIncompatibility,
  defaultProfile,
  profileProblem,
  type OfferedProfile,
  uuidv7,
  type MachineTimers,
  type RuntimeSignal,
} from './index.ts';

const at = (minutes: number) => new Date(Date.UTC(2027, 0, 1) + minutes * 60_000);
const timers = (over: Partial<MachineTimers> = {}): MachineTimers => ({
  status: 'running',
  createdAt: at(0),
  lastActivityAt: at(0),
  working: false,
  idleTimeoutSeconds: 15 * 60,
  maxLifetimeSeconds: 7 * 24 * 3600,
  ...over,
});

describe('machine lifecycle', () => {
  it('walks the normal path and refuses illegal steps', () => {
    const path = [
      'claim',
      'provider_ready',
      'runtime_connected',
      'idle_deadline',
      'paused',
      'wake',
      'runtime_connected',
      'end',
      'gone',
    ] as const;
    let s: Parameters<typeof nextMachineStatus>[0] = 'requested';
    for (const e of path) {
      const r = nextMachineStatus(s, e);
      if (!r.ok) throw new Error(r.error);
      s = r.value;
    }
    expect(s).toBe('destroyed');
    expect(nextMachineStatus('destroyed', 'wake').ok).toBe(false);
    expect(nextMachineStatus('paused', 'idle_deadline').ok).toBe(false);
    expect(nextMachineStatus('running', 'gone').ok).toBe(false);
  });

  it('can be ended from every live state, and only "gone" finishes destruction', () => {
    for (const s of [
      'requested',
      'provisioning',
      'booting',
      'running',
      'pausing',
      'paused',
      'resuming',
    ] as const) {
      expect(nextMachineStatus(s, 'end')).toEqual({ ok: true, value: 'destroying' });
    }
    expect(nextMachineStatus('destroying', 'gone')).toEqual({ ok: true, value: 'destroyed' });
    expect(nextMachineStatus('destroying', 'end').ok).toBe(false);
  });
});

describe('turn lifecycle', () => {
  it('handles approval, completion and interruption', () => {
    expect(nextTurnStatus('running', 'approval_required')).toEqual({ ok: true, value: 'awaiting_approval' });
    expect(nextTurnStatus('awaiting_approval', 'approval_resolved')).toEqual({ ok: true, value: 'running' });
    expect(nextTurnStatus('awaiting_approval', 'interrupted')).toEqual({ ok: true, value: 'interrupted' });
    expect(nextTurnStatus('completed', 'failed').ok).toBe(false);
    expect(nextTurnStatus('queued', 'cancelled')).toEqual({ ok: true, value: 'cancelled' });
  });
});

describe('clocks (R3, R4)', () => {
  it('pauses at the idle deadline, not before, and never while working', () => {
    expect(dueAction(timers(), at(14))).toBe('none');
    expect(dueAction(timers(), at(15))).toBe('pause');
    expect(dueAction(timers({ working: true }), at(600))).toBe('none');
    expect(dueAction(timers({ lastActivityAt: at(10) }), at(20))).toBe('none');
  });

  it('destroys at the lifetime deadline whether running, working or paused', () => {
    const week = 7 * 24 * 60;
    expect(dueAction(timers({ working: true }), at(week - 1))).toBe('none');
    expect(dueAction(timers({ working: true }), at(week))).toBe('destroy');
    expect(dueAction(timers({ status: 'paused' }), at(week))).toBe('destroy');
    expect(dueAction(timers({ status: 'paused' }), at(week - 1))).toBe('none');
    // Activity just before the deadline changes nothing.
    expect(dueAction(timers({ lastActivityAt: at(week - 1) }), at(week))).toBe('destroy');
    expect(dueAction(timers({ status: 'destroyed' }), at(week))).toBe('none');
  });

  it('treats passive connections and keepalives as no activity', () => {
    expect(countsAsActivity('user_message')).toBe(true);
    expect(countsAsActivity('runtime_working')).toBe(true);
    expect(countsAsActivity('passive_connection')).toBe(false);
    expect(countsAsActivity('keepalive')).toBe(false);
  });

  it('gives a silent runtime up at the limit, only while its machine runs', () => {
    const lost = (seconds: number, signal: Partial<RuntimeSignal> = {}, listeningSince = at(0)) =>
      isRuntimeLost(
        { status: 'running', statusChangedAt: at(0), lastHeartbeatAt: at(5), ...signal },
        { now: new Date(at(5).getTime() + seconds * 1000), listeningSince, limitSeconds: 60 },
      );
    expect(lost(59)).toBe(false);
    expect(lost(60)).toBe(true);
    for (const status of MachineStatus.options.filter((s) => s !== 'running')) {
      expect(lost(3_600, { status }), status).toBe(false);
    }
    // Never heard from: counts from when it began to run.
    expect(lost(59, { statusChangedAt: at(5), lastHeartbeatAt: null })).toBe(false);
    expect(lost(60, { statusChangedAt: at(5), lastHeartbeatAt: null })).toBe(true);
    // Resumed after a pause, or watched by a control plane that was down itself.
    expect(lost(3_600, { statusChangedAt: at(65) })).toBe(false);
    expect(lost(3_600, {}, at(65))).toBe(false);
  });

  it('caps the provider backstop at the provider ceiling', () => {
    expect(providerBackstopSeconds(timers({ maxLifetimeSeconds: 600 }), at(5), null)).toBe(600);
    expect(providerBackstopSeconds(timers(), at(0), 86_400)).toBe(86_400);
    expect(providerBackstopSeconds(timers({ maxLifetimeSeconds: 60 }), at(10), 86_400)).toBe(300);
  });
});

describe('permissions (R16)', () => {
  it('keeps viewers read-only and lets admins manage', () => {
    expect(can('viewer', 'session.access')).toBe(false);
    expect(can('viewer', 'approval.answer')).toBe(false);
    expect(can('viewer', 'session.create')).toBe(false);
    expect(can('member', 'session.create')).toBe(true);
    expect(can('member', 'settings.manage')).toBe(false);
    expect(can('viewer', 'settings.write_own')).toBe(false);
    expect(can('member', 'usage.read')).toBe(false);
    expect(can('admin', 'provider.manage')).toBe(true);
    expect(can('owner', 'member.manage')).toBe(true);
    expect(can('viewer', 'harness_account.use')).toBe(false);
    expect(can('member', 'harness_account.use')).toBe(true);
    expect(can('member', 'harness_account.manage')).toBe(false);
    expect(can('admin', 'harness_account.manage')).toBe(true);
  });

  it('limits sessions to their owner, with read access for admins', () => {
    const session = { ownerUserId: 'u1', projectId: 'p1' };
    expect(canAccessSession({ userId: 'u1', role: 'member' }, session, 'session.message')).toBe(true);
    expect(canAccessSession({ userId: 'u2', role: 'member' }, session, false)).toBe(false);
    expect(canAccessSession({ userId: 'u2', role: 'admin' }, session, false)).toBe(true);
    expect(canAccessSession({ userId: 'u2', role: 'admin' }, session, 'session.message')).toBe(false);
    expect(canAccessSession({ userId: 'u1', role: 'viewer' }, session, 'session.message')).toBe(false);
  });
});

describe('session on a provider (R9)', () => {
  const request = { harness: 'codex', allowProcessIsolation: false } as const;

  it('accepts isolated machines that have the harness or may have it', () => {
    expect(sessionIncompatibility({ isolation: 'vm' }, request)).toBeNull();
    expect(sessionIncompatibility({ isolation: 'microvm', harnesses: null }, request)).toBeNull();
    expect(sessionIncompatibility({ isolation: 'vm', harnesses: ['codex'] }, request)).toBeNull();
    const fake = { ...request, harness: 'fake' } as const;
    expect(sessionIncompatibility({ isolation: 'vm', harnesses: [] }, fake)).toBeNull();
  });

  it('refuses machines without the harness', () => {
    const offer = { isolation: 'vm', harnesses: ['claude-code'] };
    expect(sessionIncompatibility(offer, request)).toMatch(/do not have the codex harness/);
  });

  it('never settles for less isolation', () => {
    expect(sessionIncompatibility({ isolation: 'process' }, request)).toMatch(/only runs in development/);
    expect(
      sessionIncompatibility({ isolation: 'process' }, { ...request, allowProcessIsolation: true }),
    ).toBeNull();
    expect(sessionIncompatibility({}, { ...request, allowProcessIsolation: true })).toMatch(/not known/);
  });
});

describe('the provider profile of a session that names none', () => {
  const profile = (id: string, over: Partial<OfferedProfile> = {}): OfferedProfile => ({
    id,
    kind: 'daytona',
    projectId: null,
    disabled: false,
    capabilities: { isolation: 'microvm', harnesses: ['codex'] },
    ...over,
  });
  const wish = { projectId: 'p1', harness: 'codex', allowProcessIsolation: true } as const;
  const choose = (profiles: OfferedProfile[], rules: { allowedIds?: string[]; defaultId?: string } = {}) => {
    const chosen = defaultProfile(profiles, wish, { allowedIds: [], defaultId: null, ...rules });
    return chosen.ok ? chosen.value.id : chosen.error;
  };
  const local = profile('local', { kind: 'local', capabilities: { isolation: 'process' } });

  it('is the default of the settings, unless that one cannot run it', () => {
    expect(choose([local, profile('a'), profile('b')], { defaultId: 'b' })).toBe('b');
    expect(choose([profile('a'), profile('b', { disabled: true })], { defaultId: 'b' })).toBe('a');
    expect(choose([profile('a'), profile('b')], { defaultId: 'b', allowedIds: ['a'] })).toBe('a');
  });

  it('is the only one that fits', () => {
    const unfit = [
      profile('off', { disabled: true }),
      profile('elsewhere', { projectId: 'p2' }),
      profile('without', { capabilities: { isolation: 'vm', harnesses: [] } }),
    ];
    expect(choose([...unfit, profile('a', { projectId: 'p1' })])).toBe('a');
    expect(choose(unfit)).toBe('none');
    expect(unfit.map((item) => profileProblem(item, wish))).toEqual([
      expect.stringContaining('disabled'),
      expect.stringContaining('another project'),
      expect.stringContaining('codex harness'),
    ]);
  });

  it('is never guessed among several, except for the one of a development installation', () => {
    expect(choose([profile('a'), profile('b')])).toBe('several');
    expect(choose([profile('a'), local, profile('b')])).toBe('local');
    const production = { ...wish, allowProcessIsolation: false };
    const rules = { allowedIds: [], defaultId: null };
    expect(defaultProfile([profile('a'), local], production, rules)).toMatchObject({ value: { id: 'a' } });
  });
});

it('calls a profile version valid only while its last check passed', () => {
  const validatedAt = at(0);
  expect(profileState({ validatedAt: null, problems: [] })).toBe('draft');
  expect(profileState({ validatedAt, problems: [] })).toBe('valid');
  expect(profileState({ validatedAt, problems: ['wrong key'] })).toBe('invalid');
});

describe('uuidv7', () => {
  it('is a version 7 UUID that sorts by time', () => {
    const rnd = (n: number) => new Uint8Array(n).fill(0xab);
    const a = uuidv7(1_000, rnd);
    const b = uuidv7(2_000, rnd);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });
});
