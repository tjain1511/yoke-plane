import { useEffect, useRef, useState } from 'react';
import { useMarkSessionSeen, useRefreshSessionLists } from '../../api/queries.ts';
import { isFinished, stateOf, type Timeline } from './timeline.ts';

/** Long enough that somebody who only passes by has not read it. */
const SEEN_AFTER_MS = 1000;

const isVisible = () => document.visibilityState === 'visible';

/** Says that the person has the session open: at first, after every turn, and when they come back to the tab. */
export function useSeen(org: string, sessionId: string, timeline: Timeline) {
  const markSeen = useMarkSessionSeen(org);
  const [visible, setVisible] = useState(isVisible);
  useEffect(() => {
    const listen = () => {
      setVisible(isVisible());
    };
    document.addEventListener('visibilitychange', listen);
    return () => {
      document.removeEventListener('visibilitychange', listen);
    };
  }, []);
  const loaded = timeline.session !== null;
  const finished = timeline.turns.filter(({ status }) => isFinished(status)).length;
  useEffect(() => {
    if (!loaded || !visible) return undefined;
    const timer = setTimeout(() => {
      markSeen(sessionId);
    }, SEEN_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [loaded, visible, finished, markSeen, sessionId]);
}

/**
 * The lists ask every few seconds. What happens in the open session is known here first, so its row in the
 * sidebar does not lag behind the conversation.
 */
export function useFreshLists(org: string, timeline: Timeline) {
  const refresh = useRefreshSessionLists(org);
  const { session } = timeline;
  const shown =
    session &&
    JSON.stringify([
      session.title,
      session.machine?.status,
      session.machine?.working,
      stateOf(timeline, session.status),
    ]);
  // The list was read at about the same time as what the page starts with, so the first is no change.
  const previous = useRef(shown);
  useEffect(() => {
    if (previous.current !== null && previous.current !== shown) void refresh();
    previous.current = shown;
  }, [shown, refresh]);
}
