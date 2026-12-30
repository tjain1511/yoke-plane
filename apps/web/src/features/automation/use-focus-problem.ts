import { useEffect, useRef } from 'react';

/** Marks a group of controls that has a problem. A single control has `aria-invalid` for that. */
export const PROBLEM_GROUP = 'data-problem';

/**
 * After an attempt that left problems, takes the person to the first of them, which can be out of
 * sight in a long form. `attempt` is anything that is new after every failed attempt.
 */
export function useFocusProblem(attempt: unknown) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (attempt === null) return;
    const first = form.current?.querySelector<HTMLElement>(`[aria-invalid=true], [${PROBLEM_GROUP}]`);
    first?.scrollIntoView({ block: 'center' });
    first?.focus({ preventScroll: true });
  }, [attempt]);
  return form;
}
