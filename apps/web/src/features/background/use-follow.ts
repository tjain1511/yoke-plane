import { useLayoutEffect, useRef, useState } from 'react';

/** How far from its end a list still counts as being at it. */
const NEAR_PX = 24;

/** Keeps the end of something that grows in sight, until somebody scrolls away from it. */
export function useFollow(content: unknown, initially: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(initially);
  useLayoutEffect(() => {
    const box = ref.current;
    if (following && box) box.scrollTop = box.scrollHeight;
  }, [content, following]);
  const onScroll = () => {
    const box = ref.current;
    if (!box) return;
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_PX;
    if (atEnd !== following) setFollowing(atEnd);
  };
  return { ref, following, setFollowing, onScroll };
}
