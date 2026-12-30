/**
 * Keeps what is on screen where it is while content is added above it. Call it right before the
 * change: the library behind the conversation renders its messages later than our own state, so
 * this follows the page until the next frame has been drawn.
 */
export function keepPlace(viewport: HTMLElement): void {
  const distanceToEnd = viewport.scrollHeight - viewport.scrollTop;
  const observer = new MutationObserver(() => {
    viewport.scrollTop = viewport.scrollHeight - distanceToEnd;
  });
  observer.observe(viewport, { childList: true, subtree: true });
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      observer.disconnect();
    });
  });
}
