import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';
import { THEME_STORAGE_KEY } from '@yoke/ui';
import { setSystemDark } from '@yoke/ui/testing';
import { expect, it } from 'vitest';

const html = readFileSync('apps/web/index.html', 'utf8');
const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';

function runScript() {
  runInThisContext(script);
  return document.documentElement.dataset['theme'];
}

it.each([
  [null, false, 'light'],
  [null, true, 'dark'],
  ['system', true, 'dark'],
  ['light', true, 'light'],
  ['dark', false, 'dark'],
])('index.html: stored %s with a dark system %s paints %s', (stored, systemDark, expected) => {
  if (stored) localStorage.setItem(THEME_STORAGE_KEY, stored);
  setSystemDark(systemDark);
  expect(runScript()).toBe(expected);
});
