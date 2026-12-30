import { useRef } from 'react';

/** One key per distinct request: trying again repeats it, a changed form is a new request. */
export function useIdempotencyKey() {
  const last = useRef({ body: '', key: '' });
  return (input: unknown): string => {
    const body = JSON.stringify(input);
    if (last.current.body !== body) last.current = { body, key: crypto.randomUUID() };
    return last.current.key;
  };
}
