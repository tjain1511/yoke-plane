import { type RefObject, useCallback } from 'react';
import { pictureOf } from './afterimage.ts';

/** With more than these gone at once it is another list, not one that somebody took something from. */
const FEW = 3;
/** Longer than the animation of a row that leaves. */
const GONE_MS = 1000;

interface Place {
  top: number;
  left: number;
  width: number;
  height: number;
}

const scrollerOf = (element: HTMLElement): Element => {
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return document.documentElement;
};

/** Follows the rows of a list. Returns how to stop. */
function follow(list: HTMLElement): () => void {
  // Without the transforms of rows that are still on their way.
  const measure = () => {
    const places = new Map<HTMLElement, Place>();
    for (const row of list.querySelectorAll<HTMLElement>('li')) {
      const isInside = row.offsetParent === list;
      places.set(row, {
        top: row.offsetTop - (isInside ? 0 : list.offsetTop),
        left: row.offsetLeft - (isInside ? 0 : list.offsetLeft),
        width: row.offsetWidth,
        height: row.offsetHeight,
      });
    }
    return places;
  };

  // Filled by the observer of the size, once the browser has laid out the page. Asking now would do that twice.
  let places = new Map<HTMLElement, Place>();
  const leave = (row: HTMLElement, { top, left, width, height }: Place) => {
    const frame = list.getBoundingClientRect();
    const view = scrollerOf(list).getBoundingClientRect();
    const y = frame.top + top;
    // Nothing would cut it off outside of the part that is in sight.
    if (y < Math.max(0, view.top) || y + height > Math.min(window.innerHeight, view.bottom)) return;
    const picture = pictureOf(row);
    picture.dataset['leaving'] = '';
    Object.assign(picture.style, {
      position: 'fixed',
      top: `${String(y)}px`,
      left: `${String(frame.left + left)}px`,
      width: `${String(width)}px`,
      height: `${String(height)}px`,
      margin: '0',
      listStyle: 'none',
    });
    document.body.append(picture);
    const remove = () => {
      picture.remove();
    };
    picture.addEventListener('animationend', ({ target }) => {
      if (target === picture) remove();
    });
    setTimeout(remove, GONE_MS);
  };
  const onChange = () => {
    const before = places;
    places = measure();
    const gone = [...before].filter(([row]) => !row.isConnected);
    if (gone.length <= FEW) for (const [row, place] of gone) leave(row, place);
    for (const [row, { top }] of places) {
      const from = before.get(row);
      const way = from ? from.top - top : 0;
      if (way === 0 || Math.abs(way) > window.innerHeight) continue;
      const box = row.getBoundingClientRect();
      if (box.bottom < 0 || box.top > window.innerHeight) continue;
      row.style.setProperty('--from-y', `${String(way)}px`);
      row.dataset['glide'] = row.dataset['glide'] === 'a' ? 'b' : 'a';
    }
  };
  const onEnd = ({ target }: AnimationEvent) => {
    if (target instanceof HTMLElement && places.has(target)) delete target.dataset['glide'];
  };

  const changes = new MutationObserver(onChange);
  changes.observe(list, { childList: true, subtree: true });
  // Another width or a font moves rows too, and that is no news.
  const sizes = new ResizeObserver(() => {
    places = measure();
  });
  sizes.observe(list);
  list.addEventListener('animationend', onEnd);
  return () => {
    changes.disconnect();
    sizes.disconnect();
    list.removeEventListener('animationend', onEnd);
  };
}

/**
 * A ref for the element around the rows of a list. When a row comes, leaves or is sorted, the others glide to
 * their new places instead of jumping, and one that left fades out. The page is right at once: only pictures
 * move, with the animations of feedback.css. Give the element no scroll bar of its own. Whoever needs the
 * element too passes a ref, which is filled as well.
 */
export function useGlide(alsoRef?: RefObject<HTMLElement | null>) {
  return useCallback(
    (list: HTMLElement | null) => {
      if (alsoRef) alsoRef.current = list;
      // jsdom has no animations.
      const stop = list && 'getAnimations' in list ? follow(list) : undefined;
      return () => {
        if (alsoRef) alsoRef.current = null;
        stop?.();
      };
    },
    [alsoRef],
  );
}
