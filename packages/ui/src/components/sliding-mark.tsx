import { useLayoutEffect, useRef } from 'react';

export interface SlidingMarkProps {
  /** Finds the chosen one among what is beside the mark. */
  of: string;
  /** A line below the chosen one, instead of a surface that it lies on. */
  line?: boolean;
}

/**
 * What the chosen one of a row lies on. It slides there when another one is chosen, and is simply there when the
 * row appears or gets another size. Put it first into the row, which needs `relative isolate`.
 */
export function SlidingMark({ of, line = false }: SlidingMarkProps) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const mark = ref.current;
    const row = mark?.parentElement;
    if (!mark || !row) return;
    let chosen: HTMLElement | null = null;
    let place = { left: 0, top: 0, width: 0 };
    const put = () => {
      const next = row.querySelector<HTMLElement>(of);
      const width = next?.offsetWidth ?? 0;
      mark.hidden = width === 0;
      if (!next || width === 0) {
        chosen = null;
        return;
      }
      const { offsetLeft: left, offsetTop: top, offsetHeight: height } = next;
      if (chosen && chosen !== next) {
        mark.style.setProperty('--from-x', `${String(place.left - left)}px`);
        mark.style.setProperty('--from-y', `${String(place.top - top)}px`);
        mark.style.setProperty('--from-width', String(place.width / width));
        mark.dataset['changed'] = mark.dataset['changed'] === 'a' ? 'b' : 'a';
      } else if (left !== place.left || top !== place.top || width !== place.width) {
        delete mark.dataset['changed'];
      }
      Object.assign(mark.style, {
        left: `${String(left)}px`,
        top: `${String(top)}px`,
        width: `${String(width)}px`,
        height: `${String(height)}px`,
      });
      chosen = next;
      place = { left, top, width };
    };
    put();
    // A link of the router marks itself, without a render of the row.
    const choices = new MutationObserver(put);
    choices.observe(row, {
      subtree: true,
      childList: true,
      attributeFilter: ['aria-current', 'aria-pressed', 'data-state'],
    });
    const sizes = new ResizeObserver(put);
    sizes.observe(row);
    return () => {
      choices.disconnect();
      sizes.disconnect();
    };
  }, [of]);
  return (
    <span ref={ref} aria-hidden hidden className={line ? 'sliding-mark sliding-mark-line' : 'sliding-mark'} />
  );
}
