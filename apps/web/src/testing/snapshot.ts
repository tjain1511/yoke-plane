import type { Activity, SessionEventEnvelope, SessionSnapshot, StoredSessionEvent } from '@yoke/contracts';

const AT = '2026-12-29T12:00:00Z';

/** A subagent that runs, or whatever else is said about it. */
export const activityOf = (change: Pick<Activity, 'turnId' | 'id'> & Partial<Activity>): Activity => ({
  ...{ kind: 'subagent', title: `Agent ${change.id}`, detail: null, callId: null, parentId: null },
  ...{ reports: 'progress', stoppable: true, stopping: false, status: 'running', ending: null },
  ...{ exitCode: null, result: null, startedAt: AT, endedAt: null },
  ...change,
});

/** Stored events, numbered from `first` in the order given. */
export const stored = (events: readonly StoredSessionEvent[], first = 1): SessionEventEnvelope[] =>
  events.map((event, index) => ({ seq: first + index, at: AT, event }));

/** A snapshot as the API builds it from the events of a session. */
export const snapshotOf = (
  events: readonly StoredSessionEvent[],
  rest: Pick<SessionSnapshot, 'session'> & Partial<SessionSnapshot>,
): SessionSnapshot => {
  const timeline = rest.timeline ?? stored(events);
  return {
    v: 1,
    type: 'snapshot',
    timeline,
    hasMore: false,
    messages: timeline.flatMap(({ event }) =>
      event.type === 'message.created' || event.type === 'message.completed' ? event.message : [],
    ),
    pendingApprovals: [],
    activities: [],
    activeTurn: null,
    ...rest,
  };
};
