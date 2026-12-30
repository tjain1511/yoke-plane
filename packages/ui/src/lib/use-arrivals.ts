import { useEffect, useState } from 'react';

/**
 * For the element around a list: what has the class `arrive` and is added to it from now on fades in. What
 * was there when the list was first `ready` does not, because a whole page of moving rows is no news.
 */
export function useArrivals(ready: boolean): { 'data-live'?: '' } {
  const [live, setLive] = useState(false);
  useEffect(() => {
    if (!ready) return;
    // After the first rows were painted.
    const frame = requestAnimationFrame(() => {
      setLive(true);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [ready]);
  return ready && live ? { 'data-live': '' } : {};
}
