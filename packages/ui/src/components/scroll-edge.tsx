import { useEffect, useRef } from 'react';
import { cn } from '../lib/cn.ts';

export interface ScrollEdgeProps {
  /** `bottom`: over a bar below, while there is more to scroll to. */
  side?: 'top' | 'bottom';
  /** It hangs below its bar, which is positioned itself, and follows the scroll of the window. */
  ofBar?: boolean;
  /** For example `-mx-2`, where what scrolls has a padding. */
  className?: string;
}

/**
 * The shadow of a bar over what scrolls under it. Put it first into what scrolls, or last for the bottom. It is
 * there only once something has scrolled under the bar, and takes no room.
 */
export function ScrollEdge({ side = 'top', ofBar = false, className }: ScrollEdgeProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const edge = ref.current;
    const scroller = ofBar ? document.documentElement : edge?.parentElement;
    if (!edge || !scroller) return;
    const look = () => {
      const { scrollTop, scrollHeight, clientHeight } = scroller;
      const isOver = side === 'top' ? scrollTop > 1 : scrollHeight - clientHeight - scrollTop > 1;
      edge.toggleAttribute('data-over', isOver);
    };
    const source: HTMLElement | Window = ofBar ? window : scroller;
    source.addEventListener('scroll', look, { passive: true });
    // Also looks for the first time, once the browser has laid out the page.
    const sizes = new ResizeObserver(look);
    sizes.observe(scroller);
    return () => {
      source.removeEventListener('scroll', look);
      sizes.disconnect();
    };
  }, [side, ofBar]);
  return (
    <div
      ref={ref}
      aria-hidden
      className={cn(
        'scroll-edge',
        side === 'bottom' && 'scroll-edge-bottom',
        ofBar && 'scroll-edge-outside',
        className,
      )}
    />
  );
}
