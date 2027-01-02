import { type Activity, ActivityHarnessEvent } from '@yoke/contracts';
import { arbitraryOf, fc } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';
import { endActivity, nextActivity, requestActivityStop } from './activity.ts';

type Lived = Extract<
  ActivityHarnessEvent,
  { type: 'activity.started' | 'activity.progress' | 'activity.ended' }
>;
const LIVED = ['activity.started', 'activity.progress', 'activity.ended'];
const report = arbitraryOf(ActivityHarnessEvent)
  .map((event) => ActivityHarnessEvent.parse(event))
  .filter((event): event is Lived => LIVED.includes(event.type));
const reports = fc.array(fc.oneof(report, fc.constant('stop' as const)), { maxLength: 15 });
const at = (step: number) => ({ turnId: 'turn', now: new Date(Date.UTC(2027, 0, 1, 0, 0, step)) });

function live(
  all: readonly (Lived | 'stop')[],
  check: (before: Activity | undefined, now: Activity) => void,
) {
  let current: Activity | undefined;
  all.forEach((one, step) => {
    const before = current;
    if (one === 'stop') {
      const asked = before && requestActivityStop(before);
      if (asked?.ok) current = asked.value;
    } else {
      const next = nextActivity(before, one, at(step));
      if (next.ok) current = next.value ?? before;
    }
    if (current) check(before, current);
  });
  return current;
}

it('an activity runs or has an end with a reason, whatever is reported of it', () => {
  fc.assert(
    fc.property(reports, (all) => {
      live(all, (_before, { status, endedAt, ending, stopping }) => {
        const runs = status === 'running';
        expect([endedAt === null, ending === null]).toEqual([runs, runs]);
        if (!runs) expect(stopping).toBe(false);
      });
    }),
  );
});

it('a report that is repeated at once changes nothing of an activity but its last moment', () => {
  fc.assert(
    fc.property(reports, report, (all, one) => {
      const before = live(all, () => undefined);
      const once = nextActivity(before, one, at(20));
      fc.pre(once.ok);
      const then = once.value ?? before;
      const twice = nextActivity(then, one, at(20));
      expect(twice.ok && (twice.value ?? then)).toEqual(then);
    }),
  );
});

it('ending the activities of a turn twice is the same as once', () => {
  fc.assert(
    fc.property(reports, fc.constantFrom('completed', 'failed', 'interrupted'), (all, outcome) => {
      const activity = live(all, () => undefined);
      fc.pre(activity !== undefined);
      const over = { by: 'harness', outcome } as const;
      const once = endActivity(activity, over, at(30).now);
      expect(once.status).not.toBe('running');
      expect(endActivity(once, { by: 'platform' }, at(40).now)).toEqual(once);
    }),
  );
});
