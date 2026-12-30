import { type RefObject, useRef } from 'react';

type FocusHandler = ((event: Event) => void) | undefined;

/** Outside of a component, because it is used in events only. */
const giveBack = (event: Event, opener: RefObject<Element | null>) => {
  if (event.defaultPrevented) return;
  const element = opener.current;
  const { activeElement } = document;
  const isInside = event.target instanceof Node && event.target.contains(activeElement);
  if (activeElement && activeElement !== document.body && !isInside) {
    // The exit takes a moment, and the person went on to something else, such as a menu that would close.
    event.preventDefault();
    return;
  }
  if (!(element instanceof HTMLElement) || !element.isConnected) return;
  event.preventDefault();
  element.focus();
};

/**
 * Sends the focus back to what opened a dialog. Radix does it for a `DialogTrigger` only, and without one
 * the focus would be lost. A caller that calls `preventDefault` decides on its own.
 */
export function useFocusBack(onOpenAutoFocus: FocusHandler, onCloseAutoFocus: FocusHandler) {
  const opener = useRef<Element | null>(null);
  return {
    onOpenAutoFocus: (event: Event) => {
      const { activeElement } = document;
      const isInside = event.target instanceof Node && event.target.contains(activeElement);
      opener.current = isInside || activeElement === document.body ? null : activeElement;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      giveBack(event, opener);
    },
  };
}
