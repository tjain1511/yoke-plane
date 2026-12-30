import { SessionEvent, SessionEventEnvelope } from '@yoke/contracts';
import { readableEvents } from '../../api/stored-events.ts';

export interface ReceivedEvent {
  /** The session-level sequence number. */
  seq: number;
  event: SessionEvent;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Null for anything this version does not understand, which the contract says to ignore.
 *
 * docs/architecture/api.md shows the bare event as data, with its type only in the `event:` field,
 * while the contracts define an envelope `{ seq, at, event }`. Both are read.
 */
export function parseSessionEvent({
  type,
  data,
  lastEventId,
}: Pick<MessageEvent<string>, 'type' | 'data' | 'lastEventId'>): ReceivedEvent | null {
  const json = parseJson(data);
  if (typeof json !== 'object' || json === null) return null;
  const envelope = SessionEventEnvelope.safeParse(json);
  if (envelope.success) return { seq: envelope.data.seq, event: envelope.data.event };
  const seq = Number(lastEventId);
  if (lastEventId === '' || !Number.isInteger(seq)) return null;
  const event = SessionEvent.safeParse({
    type,
    ...json,
    ...('timeline' in json && { timeline: readableEvents(json.timeline) }),
  });
  return event.success ? { seq, event: event.data } : null;
}
