import type { AnyRouter } from '@tanstack/react-router';

/** What lies over the page. It is not in the picture, so it would seem to blink. */
const FLOATING = '[role=dialog], [role=alertdialog], [data-radix-popper-content-wrapper]';

function mayFade(): boolean {
  return (
    typeof document.startViewTransition === 'function' &&
    document.visibilityState === 'visible' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
    // The picture of a page starts at its top.
    window.scrollY === 0 &&
    document.querySelector(FLOATING) === null
  );
}

const ignore = () => undefined;

/**
 * Lets one page fade into the next where the browser can do it by itself: with View Transitions, which play
 * the animation of feedback.css on a picture. The new page is there at once and can be used. Not for a change
 * of what follows the `?`, such as a filter or an open file: that is the same page.
 */
export function fadeBetweenPages(router: AnyRouter): void {
  router.startViewTransition = (update) => {
    const from = router.state.resolvedLocation?.pathname;
    const to = router.latestLocation.pathname;
    if (from === undefined || from === to || !mayFade()) return update();
    const root = document.documentElement;
    root.dataset['turning'] = '';
    const transition = document.startViewTransition(update);
    // Rejected when the next one starts sooner, or the page is hidden. Nothing is lost then but the fade.
    transition.ready.catch(ignore);
    void transition.finished.catch(ignore).then(() => {
      delete root.dataset['turning'];
    });
    return transition.updateCallbackDone;
  };
}
