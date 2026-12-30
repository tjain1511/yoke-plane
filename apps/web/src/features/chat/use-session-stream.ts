import { SessionEvent } from '@yoke/contracts';
import { useEffect, useEffectEvent, useReducer, useState } from 'react';
import { sessionPath } from '../../api/client.ts';
import { useServices } from '../../services.tsx';
import { parseSessionEvent } from './parse-event.ts';
import { EMPTY_TIMELINE, timelineReducer } from './timeline.ts';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'closed';

const EVENT_TYPES = SessionEvent.options.map((option) => option.shape.type.value);
/** Waits before opening the stream again after the server or a proxy ended it. */
const REOPEN_DELAYS_MS = [1_000, 3_000, 5_000, 10_000, 20_000];
// EventSource.CLOSED, which stand-ins for EventSource do not have.
const CLOSED = 2;

export const sessionEventsUrl = (org: string, sessionId: string) => `${sessionPath(org, sessionId)}/events`;

/**
 * The live timeline of one session. Mount it again (with a `key`) for another session.
 *
 * The browser reconnects by itself after a dropped connection and resumes with `Last-Event-ID`. It
 * gives up when it gets an error response; then this opens a new stream, which starts with a snapshot.
 */
export function useSessionStream(
  org: string,
  sessionId: string,
  /** The server refused or ended the stream. A plain request can find out why. */
  { onEnded }: { onEnded?: () => void } = {},
) {
  const { openEventStream } = useServices();
  const [timeline, dispatch] = useReducer(timelineReducer, EMPTY_TIMELINE);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [attempt, setAttempt] = useState(0);
  const notifyEnded = useEffectEvent(() => onEnded?.());

  useEffect(() => {
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let close: () => void = () => undefined;

    const open = () => {
      const stream = openEventStream(sessionEventsUrl(org, sessionId));
      const receive = (message: Event) => {
        const received = parseSessionEvent(message as MessageEvent<string>);
        if (received) dispatch({ type: 'event', ...received });
      };
      for (const type of [...EVENT_TYPES, 'message']) stream.addEventListener(type, receive);
      stream.addEventListener('open', () => {
        failures = 0;
        setConnection('live');
      });
      stream.addEventListener('error', () => {
        if (stream.readyState !== CLOSED) {
          setConnection('reconnecting');
          return;
        }
        notifyEnded();
        const delay = REOPEN_DELAYS_MS[failures];
        failures += 1;
        if (delay === undefined) {
          setConnection('closed');
          return;
        }
        setConnection('reconnecting');
        timer = setTimeout(open, delay);
      });
      close = () => {
        stream.close();
      };
    };

    open();
    return () => {
      clearTimeout(timer);
      close();
    };
  }, [openEventStream, org, sessionId, attempt]);

  return {
    timeline,
    dispatch,
    connection,
    reconnect: () => {
      setConnection('connecting');
      setAttempt(attempt + 1);
    },
  };
}
