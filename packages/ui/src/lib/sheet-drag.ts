import { useCallback } from 'react';

export type SheetEdge = 'left' | 'right' | 'bottom';

/** In pixels: before that it is not clear where a finger goes. Less than the browser needs to start to scroll. */
const SLOP = 6;
/** This part of the sheet has to be gone for it to close, */
const FAR = 0.3;
/** or the finger was this fast, in pixels per millisecond. */
const FLICK = 0.5;
/** What a finger moves in for a reason of its own. */
const NOT_FROM = 'input, textarea, select, canvas, [contenteditable=true], [data-no-drag]';

/** Whether something between the finger and the sheet scrolls that way first. */
function scrollsItself(from: Element, panel: HTMLElement, edge: SheetEdge): boolean {
  for (let at: Element | null = from; at; at = at === panel ? null : at.parentElement) {
    if (edge === 'bottom' ? at.scrollTop > 0 : at !== panel && at.scrollWidth > at.clientWidth + 1) {
      if (edge === 'bottom' || /auto|scroll/.test(getComputedStyle(at).overflowX)) return true;
    }
  }
  return false;
}

export interface SheetDragOptions {
  /** Where it leaves, or null when it does not follow a finger now. Asked when a finger comes down. */
  edgeNow: () => SheetEdge | null;
  /** May refuse, by leaving the sheet open. Then it goes back. */
  close: () => void;
}

/** Lets a finger pull a sheet back to the edge it came from. Returns how to stop. */
export function followFinger(panel: HTMLElement, { edgeNow, close }: SheetDragOptions): () => void {
  let edge: SheetEdge = 'bottom';
  let start: { x: number; y: number } | null = null;
  let isDragging = false;
  let way = 0;
  let last = { way: 0, at: 0 };
  let speed = 0;

  const overlay = () => {
    const before = panel.previousElementSibling;
    return before instanceof HTMLElement && before.dataset['overlay'] !== undefined ? before : null;
  };
  const size = () => (edge === 'bottom' ? panel.offsetHeight : panel.offsetWidth);
  const settle = () => {
    panel.dataset['drag'] = 'settle';
    panel.style.transform = '';
    const scrim = overlay();
    if (scrim) scrim.style.opacity = '';
  };

  const onStart = (event: TouchEvent) => {
    const [touch] = event.touches;
    start = null;
    isDragging = false;
    way = 0;
    speed = 0;
    const { target } = event;
    if (!touch || event.touches.length > 1 || !(target instanceof Element)) return;
    const now = edgeNow();
    if (!now) return;
    edge = now;
    if (target.closest(NOT_FROM) || scrollsItself(target, panel, edge)) return;
    start = { x: touch.clientX, y: touch.clientY };
    last = { way: 0, at: event.timeStamp };
  };
  const onMove = (event: TouchEvent) => {
    const [touch] = event.touches;
    if (!start || !touch) return;
    const x = touch.clientX - start.x;
    const y = touch.clientY - start.y;
    const along = edge === 'bottom' ? y : edge === 'right' ? x : -x;
    const across = Math.abs(edge === 'bottom' ? x : y);
    if (!isDragging) {
      if (Math.max(Math.abs(along), across) < SLOP) return;
      if (along <= across) {
        start = null;
        return;
      }
      isDragging = true;
    }
    // The sheet moves, so nothing scrolls, and lifting the finger presses nothing.
    if (event.cancelable) event.preventDefault();
    way = Math.max(0, along - SLOP);
    const passed = event.timeStamp - last.at;
    if (passed > 0) speed = (way - last.way) / passed;
    last = { way, at: event.timeStamp };
    panel.dataset['drag'] = 'move';
    const shift = edge === 'left' ? -way : way;
    panel.style.transform =
      edge === 'bottom' ? `translateY(${String(shift)}px)` : `translateX(${String(shift)}px)`;
    const scrim = overlay();
    if (scrim) scrim.style.opacity = String(1 - Math.min(1, way / Math.max(1, size())));
  };
  const onEnd = () => {
    if (!isDragging) return;
    isDragging = false;
    start = null;
    if (way < size() * FAR && speed < FLICK) {
      settle();
      return;
    }
    // From here the exit animation goes on.
    close();
    requestAnimationFrame(() => {
      if (panel.isConnected && panel.dataset['state'] === 'open') settle();
    });
  };
  const onCancel = () => {
    if (isDragging) settle();
    isDragging = false;
    start = null;
  };
  const onSettled = ({ target }: Event) => {
    if (target === panel && panel.dataset['drag'] === 'settle') delete panel.dataset['drag'];
  };

  panel.addEventListener('touchstart', onStart, { passive: true });
  panel.addEventListener('touchmove', onMove, { passive: false });
  panel.addEventListener('touchend', onEnd);
  panel.addEventListener('touchcancel', onCancel);
  panel.addEventListener('transitionend', onSettled);
  return () => {
    panel.removeEventListener('touchstart', onStart);
    panel.removeEventListener('touchmove', onMove);
    panel.removeEventListener('touchend', onEnd);
    panel.removeEventListener('touchcancel', onCancel);
    panel.removeEventListener('transitionend', onSettled);
  };
}

/** The button of a sheet that closes it, which every sheet has. Whoever refuses to close refuses this too. */
export const SHEET_CLOSE = 'data-sheet-close';

/** From this width on a dialog stands in the middle. */
const WIDE = '(min-width: 40rem)';

/** A ref for a panel that is a sheet. A dialog is one on a phone only, so it has no edge on a wide screen. */
export function useSheetDrag({ phone, wide }: { phone: SheetEdge; wide: SheetEdge | null }) {
  return useCallback(
    (panel: HTMLElement | null) => {
      if (!panel) return;
      return followFinger(panel, {
        edgeNow: () => (window.matchMedia(WIDE).matches ? wide : phone),
        close: () => {
          panel.querySelector<HTMLElement>(`[${SHEET_CLOSE}]`)?.click();
        },
      });
    },
    [phone, wide],
  );
}
