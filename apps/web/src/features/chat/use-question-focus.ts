import { useEffect, useLayoutEffect, useRef } from 'react';
import { useChat } from './chat-context.ts';
import { focusNextApproval } from './focus.ts';

/** Whether moving the focus would take it away from something the person is doing. */
function isIdle(element: Element | null) {
  return (
    element === null ||
    element === document.body ||
    (element instanceof HTMLTextAreaElement && element.value === '')
  );
}

/** A card that waits for an answer gets the focus of who can give it, and passes it on when it goes. */
export function useQuestionFocus() {
  const { access } = useChat();
  const card = useRef<HTMLDivElement>(null);
  const canAnswer = access === 'write';
  useEffect(() => {
    if (canAnswer && isIdle(document.activeElement)) card.current?.focus({ preventScroll: true });
  }, [canAnswer]);

  // A layout effect is cleaned up while the card is still in the page, so it can tell who had the focus.
  useLayoutEffect(() => {
    const element = card.current;
    return () => {
      if (element?.contains(document.activeElement)) queueMicrotask(focusNextApproval);
    };
  }, []);
  return card;
}
