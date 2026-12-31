import { useCallback, useRef } from 'react';

/** Longer than any exit animation, for one that never says that it ended. */
const AT_MOST_MS = 1000;

/** A copy of one of these does something: a page in a frame runs again from its beginning, a film loads again. */
const ALIVE = 'iframe, object, embed, video, audio';

/** What a person sees of an element that is on its way out. It is a picture: nothing in it can be used. */
export function pictureOf(element: HTMLElement): HTMLElement {
  const picture = element.cloneNode(true) as HTMLElement;
  // A clone does not have what somebody typed.
  const fields = picture.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  element
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
    .forEach((field, index) => {
      const copy = fields[index];
      if (copy && field.type !== 'file') copy.value = field.value;
    });
  // Only the room that they took is left.
  for (const alive of picture.querySelectorAll<HTMLElement>(ALIVE)) {
    const room = document.createElement('div');
    room.className = alive.className;
    room.style.cssText = alive.style.cssText;
    alive.replaceWith(room);
  }
  for (const named of [picture, ...picture.querySelectorAll('[id]')]) named.removeAttribute('id');
  picture.removeAttribute('role');
  picture.setAttribute('aria-hidden', 'true');
  picture.setAttribute('inert', '');
  picture.style.pointerEvents = 'none';
  picture.dataset['state'] = 'closed';
  return picture;
}

/** Marks what holds a secret. A copy would stay in the page for a moment after the person has closed it. */
const SECRET = '[data-secret]';

function leave(element: HTMLElement) {
  // Closed already, so it has left on its own. jsdom has no animations.
  if (element.dataset['state'] !== 'open' || !('getAnimations' in element)) return;
  if (element.matches(SECRET) || element.querySelector(SECRET)) return;
  const { scrollTop } = element;
  queueMicrotask(() => {
    // Only the ref has changed, and the element stays.
    if (element.isConnected) return;
    const picture = pictureOf(element);
    document.body.append(picture);
    picture.scrollTop = scrollTop;
    const remove = () => {
      picture.remove();
    };
    picture.addEventListener('animationend', ({ target }) => {
      if (target === picture) remove();
    });
    setTimeout(remove, AT_MOST_MS);
  });
}

/**
 * A ref that plays the exit animation of a dialog which left the page while it was open. Radix plays it only
 * when `open` turns false, but most dialogs are there or not, with `{editing && <EditDialog />}`. Keeping
 * those alive for the animation would also delay what follows, such as the focus going back.
 */
export function useAfterimage() {
  const own = useRef<HTMLElement | null>(null);
  return useCallback((element: HTMLElement | null) => {
    // React takes the ref away while the element is still in the page.
    if (element === null && own.current) leave(own.current);
    own.current = element;
  }, []);
}
