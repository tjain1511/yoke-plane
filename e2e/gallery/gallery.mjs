// Opens /gallery and /gallery/brand in both themes and two sizes. Fails on accessibility violations, console errors
// and sideways page scroll. Pictures go to /tmp/gallery and, with an overlay open, to /tmp/overlays.
/* global axe, document */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { settled, withoutMotion } from './settled.mjs';

const WEB_URL = 'http://127.0.0.1:5173';
const OUT = '/tmp/gallery';
const AXE_PATH = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const SIZES = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };

const PAGES = [
  { name: 'gallery', path: '/gallery', heading: 'Component gallery', overlays: true },
  { name: 'brand', path: '/gallery/brand', heading: 'Brand', overlays: false },
  { name: 'motion', path: '/gallery/motion', heading: 'Elevation and motion', overlays: false },
];

mkdirSync(OUT, { recursive: true });
const problems = [];

/** `scope` limits the check to an overlay: the page behind it is hidden and inert on purpose. */
async function checkAxe(page, where, scope = 'html') {
  const violations = await withoutMotion(page, () =>
    page.evaluate(async (scope) => (await axe.run(scope)).violations, scope),
  );
  for (const { id, nodes } of violations) {
    for (const node of nodes) problems.push(`${where}: ${id}: ${node.html}\n    ${node.failureSummary}`);
  }
  console.error(`${where}: ${violations.length} axe violations`);
}

/** Opens each overlay, checks it, saves a picture, and closes it. */
async function checkOverlays(page, where, file) {
  for (const [button, role] of [
    ['Open dialog', 'dialog'],
    ['Open alert dialog', 'alertdialog'],
    ['Open menu', 'menu'],
    ['Open popover', 'dialog'],
    ['Open sheet', 'dialog'],
  ]) {
    await page.getByRole('button', { name: button, exact: true }).click();
    await page.getByRole(role).waitFor();
    await settled(page);
    await checkAxe(page, `${where}, ${button}`, `[role=${role}]`);
    await page.screenshot({
      path: `/tmp/overlays/${file}-${button.replaceAll(' ', '-')}.png`,
    });
    await page.keyboard.press('Escape');
    await page.getByRole(role).waitFor({ state: 'detached' });
  }

  await page.getByRole('combobox', { name: 'Harness', exact: true }).click();
  await page.getByRole('listbox').waitFor();
  await settled(page);
  await checkAxe(page, `${where}, select`, '[role=listbox]');
  await page.screenshot({ path: `/tmp/overlays/${file}-select.png` });
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Success toast' }).click();
  await page.getByRole('button', { name: 'Error toast' }).click();
  await settled(page);
  await checkAxe(page, `${where}, toasts`);
  await page.screenshot({ path: `/tmp/overlays/${file}-toasts.png` });
}

async function check(browser, { name, path, heading, overlays }, colorScheme, size) {
  const viewport = SIZES[size];
  const where = `${name} ${colorScheme} ${size}`;
  // The theme follows the system here, which exercises that path too.
  const page = await browser.newPage({ viewport, colorScheme });
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) problems.push(`${where}: console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`${where}: ${error.message}`));

  await page.goto(WEB_URL + path);
  await page.getByRole('heading', { level: 1, name: heading }).waitFor();
  await page.addScriptTag({ path: AXE_PATH });
  // Stands in for the system font of a real desktop.
  await page.addStyleTag({ content: ':root { --font-family-sans: Inter; }' });
  const { theme, overflow } = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  if (theme !== colorScheme) problems.push(`${where}: the page shows the ${theme} theme`);
  if (overflow > 0) problems.push(`${where}: the page scrolls sideways by ${overflow}px`);

  const picture = await page.screenshot({ fullPage: true, animations: 'disabled' });
  // 256 colours are enough for this page and make the committed files much smaller.
  await sharp(picture).png({ palette: true }).toFile(`${OUT}/${name}-${colorScheme}-${size}.png`);
  await checkAxe(page, where);
  if (overlays) await checkOverlays(page, where, `${colorScheme}-${size}`);
  await page.close();
}

const browser = await chromium.launch();
for (const colorScheme of ['light', 'dark']) {
  for (const size of Object.keys(SIZES)) {
    for (const page of PAGES) await check(browser, page, colorScheme, size);
  }
}
await browser.close();

for (const problem of problems) console.error(problem);
console.error(problems.length === 0 ? 'No problems found' : `${problems.length} problems found`);
process.exitCode = problems.length === 0 ? 0 : 1;
