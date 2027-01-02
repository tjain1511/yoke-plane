import type { Session, StoredSessionEvent } from '@yoke/contracts';
import { demoId, LIMITS, machine, PROJECT_ID, timestamps, USER_ID } from './demo-data.ts';
import { PROFILE_IDS } from './demo-settings.ts';

/** A staged checkout release for the video. Keep the browser test scenarios separate. */
export function videoScenes(now: number) {
  const at = timestamps(now);
  function scene(
    index: number,
    details: Pick<Session, 'title' | 'harness' | 'model' | 'provider'>,
    prompt: string,
    reply: string,
  ) {
    const lastActivityAt = at(-index * 60_000);
    const session: Session = {
      ...details,
      id: demoId('004', 100 + index),
      projectId: PROJECT_ID,
      ownerUserId: USER_ID,
      status: 'open',
      effective: LIMITS,
      machine: machine(now),
      createdAt: at(-30 * 60_000),
      lastActivityAt,
    };
    const turnId = demoId('006', 100 + index);
    const events: StoredSessionEvent[] = [
      {
        v: 1,
        type: 'message.created',
        message: {
          id: demoId('005', 5000 + index * 2),
          seq: 1,
          role: 'user',
          body: prompt,
          turnId,
          createdAt: at(-(index + 1) * 60_000),
        },
      },
      { v: 1, type: 'turn.started', turnId, model: session.model ?? null },
      {
        v: 1,
        type: 'message.completed',
        turnId,
        message: {
          id: demoId('005', 5001 + index * 2),
          seq: 2,
          role: 'assistant',
          body: reply,
          turnId,
          createdAt: lastActivityAt,
        },
      },
      { v: 1, type: 'turn.completed', turnId, denied: [] },
    ];
    return { session, events };
  }

  return [
    scene(
      8,
      {
        title: 'Prevent duplicate orders',
        harness: 'codex',
        model: 'gpt-5.5',
        provider: { id: PROFILE_IDS.aws, kind: 'aws-ec2', name: 'aws-ireland', canPause: true },
      },
      'A checkout retry sometimes creates a second order. Trace the request and fix the duplicate without blocking a new purchase.',
      'The first order was saved before the browser timed out. On retry, the browser sent a new request ID, so the server created another order.\n\n**I changed how checkout handles retries.**\n\n- The browser now reuses the checkout ID until the purchase finishes.\n- A unique constraint on `(store_id, checkout_id)` prevents two requests from creating separate orders.\n- A retry returns the original order number. A new purchase gets a fresh checkout ID.',
    ),
    scene(
      2,
      {
        title: 'Verify checkout retries',
        harness: 'claude-code',
        model: 'opus',
        provider: { id: PROFILE_IDS.team, kind: 'daytona', name: 'team-eu', canPause: true },
      },
      'Review the checkout fix before we ship. What happens if two requests arrive together, or the customer buys the same item again?',
      'I replayed both cases against the checkout API.\n\n**Concurrent requests**\n\nBoth requests returned order `#1842`. The database contained one order and the inventory count dropped by one.\n\n**Repeat purchase**\n\nA fresh checkout for the same item created order `#1843`. The inventory count dropped by one more.\n\nI added both cases to `checkout.integration.ts` so the release suite covers them.',
    ),
  ];
}
