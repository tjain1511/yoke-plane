import { MachineStatus, TurnStatus } from '@yoke/contracts';
import { fc } from '@yoke/contracts/testing';
import { describe, expect, it } from 'vitest';
import { dueAction, lifetimeDeadline } from './clocks.ts';
import { isLiveMachine, type MachineEvent, nextMachineStatus } from './machine.ts';
import { planMove } from './move.ts';
import { type DeletionEvent, nextDeletionStatus, STORED_SESSION_STATUSES } from './session-deletion.ts';
import { isTurnActive, isTurnFinished, nextTurnStatus, type TurnEvent } from './turn.ts';
import { planPause, planWake } from './wake.ts';

const TURN_EVENTS: readonly TurnEvent[] = [
  ...(['dispatched', 'first_event', 'approval_required', 'approval_resolved', 'completed'] as const),
  ...(['failed', 'interrupted', 'cancelled', 'joined'] as const),
];
const DELETION_EVENTS: readonly DeletionEvent[] = ['delete', 'purge'];

/** Everything that can happen to a machine, in any order: also too late, twice, or when nobody expects it. */
type Step =
  | { kind: 'event'; event: MachineEvent }
  | { kind: 'time'; seconds: number }
  | { kind: 'work'; working: boolean }
  | { kind: 'clock' | 'wake' | 'pause' | 'move' };
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('event'),
      event: fc.constantFrom<MachineEvent[]>(
        ...(['claim', 'provider_ready', 'runtime_connected', 'paused'] as const),
        ...(['boot_timeout', 'provider_rejected', 'gone'] as const),
      ),
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('time'), seconds: fc.nat(400) }) },
  fc.record({ kind: fc.constant('work'), working: fc.boolean() }),
  { weight: 3, arbitrary: fc.record({ kind: fc.constantFrom('clock', 'wake', 'pause', 'move') }) },
);

/** A machine as the services keep it: they only ever store what the functions of the domain answer. */
class Machine {
  status: MachineStatus = 'requested';
  now = new Date(Date.UTC(2027, 0, 1));
  working = false;
  lastActivityAt = this.now;
  readonly createdAt = this.now;
  readonly idleTimeoutSeconds = 300;
  readonly maxLifetimeSeconds = 1_000;

  get deadline(): Date {
    return lifetimeDeadline(this);
  }

  apply(event: MachineEvent): void {
    const next = nextMachineStatus(this.status, event);
    if (next.ok) this.status = next.value;
  }

  take(one: Step): void {
    const open = { sessionStatus: 'open', turns: [] } as const;
    switch (one.kind) {
      case 'event':
        this.apply(one.event);
        break;
      case 'time':
        this.now = new Date(this.now.getTime() + one.seconds * 1000);
        break;
      case 'work':
        this.working = one.working;
        break;
      case 'clock': {
        const due = dueAction(this, this.now);
        if (due !== 'none') this.apply(due === 'pause' ? 'idle_deadline' : 'end');
        break;
      }
      case 'wake': {
        const machine = { status: this.status, isSuperseded: false, lifetimeDeadlineAt: this.deadline };
        const plan = planWake({ ...open, machine, startNew: false, now: this.now });
        if (plan.ok && plan.value === 'wake') this.apply('wake');
        break;
      }
      case 'pause': {
        const plan = planPause({ ...open, machine: this.status, working: this.working, canPause: true });
        if (plan.ok && plan.value) this.status = plan.value;
        break;
      }
      case 'move': {
        const plan = planMove({ ...open, machine: this.status, from: 'here', to: 'there' });
        if (plan.ok && plan.value.machine) this.status = plan.value.machine;
      }
    }
  }
}

describe('whatever happens to a machine', () => {
  const steps = fc.array(step, { maxLength: 60 });
  /** What was true before and after each step. */
  const walk = (
    all: readonly Step[],
    check: (before: MachineStatus, machine: Machine, one: Step) => void,
  ) => {
    const machine = new Machine();
    for (const one of all) {
      const before = machine.status;
      machine.take(one);
      check(before, machine, one);
    }
    return machine;
  };

  it('it never comes back from its end', () => {
    fc.assert(
      fc.property(steps, (all) => {
        walk(all, (before, { status }) => {
          if (!isLiveMachine(before)) expect(status).toBe(before);
          if (before === 'destroying') expect(['destroying', 'destroyed']).toContain(status);
        });
      }),
    );
  });

  it('it is never paused while it works', () => {
    fc.assert(
      fc.property(steps, (all) => {
        walk(all, (before, { status, working }) => {
          if (before !== 'pausing' && status === 'pausing') expect(working).toBe(false);
        });
      }),
    );
  });

  it('after its lifetime nothing wakes it, and the clock ends it', () => {
    fc.assert(
      fc.property(steps, (all) => {
        const machine = walk(all, (before, { status, now, deadline }, { kind }) => {
          if (kind === 'wake' && now >= deadline) expect(status).toBe(before);
        });
        machine.take({ kind: 'time', seconds: machine.maxLifetimeSeconds });
        const isClocked = !['requested', 'provisioning'].includes(machine.status);
        machine.take({ kind: 'clock' });
        if (isClocked) expect(['destroying', 'destroyed', 'failed']).toContain(machine.status);
      }),
    );
  });

  it('it can be ended, and then nothing of it is left', () => {
    fc.assert(
      fc.property(steps, (all) => {
        const machine = walk(all, () => undefined);
        machine.take({ kind: 'move' });
        machine.apply('gone');
        expect(isLiveMachine(machine.status)).toBe(false);
      }),
    );
  });
});

describe('whatever is reported of a turn', () => {
  const reports = fc.array(fc.constantFrom(...TURN_EVENTS), { maxLength: 30 });

  it('it ends at most once, and a report that is repeated changes nothing', () => {
    fc.assert(
      fc.property(fc.constantFrom(...TurnStatus.options), reports, (start, events) => {
        let status = start;
        for (const event of events) {
          const next = nextTurnStatus(status, event);
          if (isTurnFinished(status)) expect(next.ok).toBe(false);
          if (!next.ok) continue;
          const again = nextTurnStatus(next.value, event);
          expect(again.ok ? again.value : next.value).toBe(next.value);
          // Once the agent has it, it is never on its way to the agent again.
          if (isTurnActive(status)) expect(next.value).not.toBe('queued');
          status = next.value;
        }
      }),
    );
  });
});

describe('whatever is asked of a session that is deleted', () => {
  it('it only goes on to its end, and one request counts once', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...STORED_SESSION_STATUSES),
        fc.array(fc.constantFrom(...DELETION_EVENTS)),
        (start, events) => {
          let status = start;
          for (const event of events) {
            const next = nextDeletionStatus(status, event);
            if (!next.ok) continue;
            expect(STORED_SESSION_STATUSES.indexOf(next.value)).toBeGreaterThan(
              STORED_SESSION_STATUSES.indexOf(status),
            );
            expect(nextDeletionStatus(next.value, event).ok).toBe(false);
            status = next.value;
          }
        },
      ),
    );
  });
});
