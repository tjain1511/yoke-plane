/* global document */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

await mkdir('public', { recursive: true });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 3,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  const origin = process.env.DEMO_ORIGIN ?? 'http://127.0.0.1:5174';
  for (const [name, title, response, model] of [
    ['fix', 'Prevent duplicate orders', 'A retry returns the original order number', 'GPT-5.5'],
    ['review', 'Verify checkout retries', 'checkout.integration.ts', 'Opus'],
  ]) {
    await page.goto(origin + '/o/acme/sessions?video');
    const list = page.getByRole('list', { name: 'Sessions' });
    await list.getByRole('link', { name: title }).click();
    await page.getByText(response, { exact: false }).first().waitFor();
    await page.getByRole('textbox', { name: 'Message' }).waitFor();
    await page.getByRole('button', { name: 'Model: ' + model }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.doesNotMatch(await page.locator('body').innerText(), /Scripted|development|Fake Deep|\bLocal\b/i);
    const png = await page.screenshot({ path: 'public/' + name + '.png', animations: 'disabled' });
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [3840, 2160]);
  }
} finally {
  await browser.close();
}
