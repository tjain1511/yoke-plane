import { useState } from 'react';

export interface ChangeMark {
  'data-changed'?: 'a' | 'b';
}

/**
 * For an element with the class `highlight`: a trace of colour each time that `value` is another one, and none
 * for the first. The two names take turns, so that the trace starts again when the next change comes soon.
 */
export function useChange(value: unknown): ChangeMark {
  const [seen, setSeen] = useState({ value, changes: 0 });
  if (!Object.is(seen.value, value)) setSeen({ value, changes: seen.changes + 1 });
  if (seen.changes === 0) return {};
  return { 'data-changed': seen.changes % 2 === 1 ? 'a' : 'b' };
}
