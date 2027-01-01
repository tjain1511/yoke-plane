import { type RefObject, useEffect, useRef } from 'react';

/**
 * Ends what waits at a server for this person when they leave, in whatever way. Set the answer to `false`
 * once it has ended by itself.
 */
export function useEndOnLeave(id: string, end: (id: string) => void): RefObject<boolean> {
  const open = useRef(true);
  const leave = useRef<() => void>(() => undefined);
  useEffect(() => {
    leave.current = () => {
      if (open.current) end(id);
    };
  });
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // React runs effects twice in development, so not at once.
      setTimeout(() => {
        if (!mounted.current) leave.current();
      });
    };
  }, []);
  return open;
}
