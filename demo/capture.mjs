/* global document */
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

await mkdir('public', { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1.5,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  const origin = process.env.DEMO_ORIGIN ?? 'http://127.0.0.1:5174';
  await page.goto(origin + '/o/acme/sessions');
  await page.getByRole('list', { name: 'Sessions' }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: 'public/sessions.png', animations: 'disabled' });
} finally {
  await browser.close();
}
