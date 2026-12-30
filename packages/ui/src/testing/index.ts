// Also gives importing test files the types of the matchers.
import '@testing-library/jest-dom/vitest';
import axe from 'axe-core';

/**
 * One line per accessibility violation, so a test can expect `[]`.
 * jsdom has no layout: contrast is covered by tokens.test.ts and by e2e/gallery in a browser.
 */
export async function axeViolations(element: Element): Promise<string[]> {
  const { violations } = await axe.run(element, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  return violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`));
}
export { setSystemDark, setWindowWidth } from './system-theme.ts';
