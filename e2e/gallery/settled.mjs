/* global CSSStyleSheet, document, performance, MutationObserver, setTimeout */

/** Without a change for this long, a page has come to rest. Longer than any pause between two steps of ours. */
const QUIET_MS = 300;

/**
 * Waits until a page has come to rest: its fonts are there, no transition is under way, and nothing was added,
 * changed or scrolled for a moment. For pictures, positions and contrast, which are wrong before that on a busy
 * computer and need no wait on a quick one. What moves for ever does not count, and a page that always changes,
 * such as one where an answer is written, is taken as it is after `limitMs`.
 */
export async function settled(page, limitMs = 5_000) {
  await page.evaluate(
    async ({ quietMs, limitMs }) => {
      await document.fonts.ready;
      const end = performance.now() + limitMs;
      let changedAt = performance.now();
      const changed = () => {
        changedAt = performance.now();
      };
      const observer = new MutationObserver(changed);
      observer.observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
      document.addEventListener('scroll', changed, true);
      const isMoving = () =>
        document
          .getAnimations()
          .some((one) => one.playState === 'running' && one.effect?.getComputedTiming().endTime !== Infinity);
      while (performance.now() < end && (isMoving() || performance.now() - changedAt < quietMs)) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      observer.disconnect();
      document.removeEventListener('scroll', changed, true);
    },
    { quietMs: QUIET_MS, limitMs },
  );
}

/**
 * Checks a page while nothing can fade. A message that goes by itself may begin to leave at any moment, also after
 * the page came to rest, and is hard to read for as long as that takes. Here it is gone at once.
 */
export async function withoutMotion(page, check) {
  await page.evaluate(() => {
    const still = new CSSStyleSheet();
    still.replaceSync(
      '*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition: none !important }',
    );
    document.adoptedStyleSheets.push(still);
  });
  try {
    return await check();
  } finally {
    await page.evaluate(() => void document.adoptedStyleSheets.pop());
  }
}
