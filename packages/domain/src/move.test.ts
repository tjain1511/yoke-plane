import { MachineStatus } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { type MoveRequest, type OfferedProfile, planMove, profileProblem } from './index.ts';

const request = (over: Partial<MoveRequest> = {}): MoveRequest => ({
  sessionStatus: 'open',
  turns: [],
  machine: 'running',
  from: 'a',
  to: 'b',
  ...over,
});

describe('moving a session to another provider profile (M9-03)', () => {
  it('ends every live machine, and only those', () => {
    const over: MachineStatus[] = ['destroyed', 'failed'];
    for (const machine of MachineStatus.options) {
      const expected = over.includes(machine) ? null : 'destroying';
      expect(planMove(request({ machine })), machine).toEqual({ ok: true, value: { machine: expected } });
    }
    expect(planMove(request({ machine: null }))).toEqual({ ok: true, value: { machine: null } });
  });

  it('is refused while a turn is not over, for a closed session and for the profile it has', () => {
    for (const status of ['queued', 'dispatched', 'running', 'awaiting_approval'] as const) {
      const turns = ['completed', status] as const;
      expect(planMove(request({ turns })), status).toEqual({ ok: false, error: 'turn_unfinished' });
    }
    const turns = ['completed', 'failed', 'interrupted', 'cancelled'] as const;
    expect(planMove(request({ turns })).ok).toBe(true);
    const archived = request({ sessionStatus: 'archived', turns: ['queued'] });
    expect(planMove(archived)).toEqual({ ok: false, error: 'session_closed' });
    // What a repeated move meets: nothing happens twice.
    expect(planMove(request({ to: 'a' }))).toEqual({ ok: false, error: 'same_profile' });
  });

  it('needs a profile that is enabled, open to the project and able to run the harness', () => {
    const session = { projectId: 'p1', harness: 'codex', allowProcessIsolation: false } as const;
    const profile: OfferedProfile = {
      id: 'a',
      kind: 'aws-ec2',
      disabled: false,
      projectId: null,
      capabilities: { isolation: 'vm', harnesses: ['codex'] },
    };
    expect(profileProblem(profile, session)).toBeNull();
    expect(profileProblem({ ...profile, projectId: 'p1' }, session)).toBeNull();
    expect(profileProblem({ ...profile, projectId: 'p2' }, session)).toContain('another project');
    expect(profileProblem({ ...profile, disabled: true }, session)).toContain('disabled');
    const without = { ...profile, capabilities: { isolation: 'vm', harnesses: [] } };
    expect(profileProblem(without, session)).toContain('do not have the codex harness');
  });
});
