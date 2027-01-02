// Measures how smooth the app is on a phone with a slow processor: frames and long tasks while the list of
// sessions scrolls, while an answer is written, and while a drawer, a menu and a dialog open. Also how many bytes
// the first page needs. Called by app.mjs after its pages, or alone with `node frames.mjs`. It reports, and fails
// only when something is far from smooth: the machines that run it are shared and have no graphics card.
/* global document, performance, PerformanceObserver, requestAnimationFrame */
import { URL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { settled } from './settled.mjs';

const WEB_URL = 'http://127.0.0.1:5173';
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
/** Like a phone in the middle of the market, compared with a computer. */
const SLOWER = 4;
/** In milliseconds. Half of all frames have to be better than this, on any machine. */
const MEDIAN_LIMIT = 34;
const chat = (number) => `/o/acme/sessions/00000000-0000-4000-8004-${String(number).padStart(12, '0')}`;

/** Frames and long tasks from now on, until `stop` is called in the page. */
const watch = (page) =>
  page.evaluate(() => {
    const frames = [];
    const tasks = [];
    let last = performance.now();
    let isOver = false;
    const observer = new PerformanceObserver((list) => {
      for (const { duration } of list.getEntries()) tasks.push(duration);
    });
    observer.observe({ type: 'longtask' });
    const next = (now) => {
      frames.push(now - last);
      last = now;
      if (!isOver) requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
    globalThis.stopFrames = () => {
      isOver = true;
      observer.disconnect();
      return { frames: frames.slice(1), tasks };
    };
  });

const at = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;

/** Each opens a page, and gives what is done while it is measured. */
const SCENES = [
  {
    name: 'sessions, scrolling',
    path: '/o/acme/sessions',
    ready: (page) => page.getByRole('list', { name: 'Sessions' }).waitFor(),
    act: async (page) => {
      for (let step = 0; step < 24; step += 1) {
        await page.mouse.wheel(0, step < 12 ? 120 : -120);
        await page.waitForTimeout(60);
      }
    },
  },
  {
    name: 'chat, while an answer is written',
    path: chat(3),
    ready: (page) => page.getByRole('button', { name: 'Send', exact: true }).waitFor(),
    act: async (page) => {
      await page.getByRole('textbox', { name: 'Message' }).fill('Write about the redirect in some detail');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.waitForTimeout(5000);
    },
  },
  {
    name: 'drawer, opening and closing',
    path: chat(4),
    ready: (page) => page.getByRole('button', { name: 'Open navigation' }).waitFor(),
    act: async (page) => {
      for (let round = 0; round < 3; round += 1) {
        await page.getByRole('button', { name: 'Open navigation' }).click();
        await page.waitForTimeout(450);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(400);
      }
    },
  },
  {
    name: 'sheet of a dialog, opening and closing',
    path: '/o/acme/new',
    ready: (page) => page.getByRole('button', { name: /^Compute provider/ }).waitFor(),
    act: async (page) => {
      for (let round = 0; round < 3; round += 1) {
        await page.getByRole('button', { name: /^Repository/ }).click();
        await page.waitForTimeout(500);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(400);
      }
    },
  },
  {
    name: 'sheet of a dialog, under a finger',
    path: '/o/acme/new',
    ready: (page) => page.getByRole('button', { name: /^Compute provider/ }).waitFor(),
    act: async (page, touch) => {
      const sheet = page.getByRole('dialog');
      await page.getByRole('button', { name: /^Repository/ }).click();
      await settled(page);
      const top = (await sheet.getByRole('heading').first().boundingBox()).y + 8;
      await pull(page, touch, { from: top, to: top + 60 });
      await settled(page);
      if ((await sheet.count()) !== 1) throw new Error('a short pull closed the sheet');
      const back = (await sheet.getByRole('heading').first().boundingBox()).y + 8;
      if (Math.abs(back - top) > 1) throw new Error('the sheet did not go back to its place');
      await pull(page, touch, { from: top, to: top + 400 });
      await sheet.waitFor({ state: 'detached', timeout: 2000 });
      await page.waitForTimeout(300);
    },
  },
];

/** A finger that goes down in the middle of the page, slowly enough not to be a flick. */
async function pull(page, touch, { from, to }) {
  const x = 190;
  const steps = 20;
  await touch('touchStart', [{ x, y: from }]);
  for (let step = 1; step <= steps; step += 1) {
    await touch('touchMove', [{ x, y: from + ((to - from) * step) / steps }]);
    await page.waitForTimeout(24);
  }
  await touch('touchEnd', []);
}

/** Returns what is wrong. */
export async function measureFrames() {
  const browser = await chromium.launch();
  const problems = [];
  for (const { name, path, ready, act } of SCENES) {
    const context = await browser.newContext(PHONE);
    const page = await context.newPage();
    try {
      await page.goto(WEB_URL + path);
      await ready(page);
      await settled(page);
      const session = await context.newCDPSession(page);
      await session.send('Emulation.setCPUThrottlingRate', { rate: SLOWER });
      await watch(page);
      await act(page, (type, touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints }));
      const { frames, tasks } = await page.evaluate(() => globalThis.stopFrames());
      const sorted = frames.toSorted((a, b) => a - b);
      const median = at(sorted, 0.5);
      const late = frames.filter((ms) => ms > 25).length;
      console.error(
        `frames: ${name}: ${frames.length} frames, median ${median.toFixed(1)} ms, 95% below ` +
          `${at(sorted, 0.95).toFixed(1)} ms, ${((100 * late) / frames.length).toFixed(1)}% late, ` +
          `${tasks.length} long tasks of ${Math.round(tasks.reduce((sum, ms) => sum + ms, 0))} ms in all`,
      );
      if (median > MEDIAN_LIMIT) problems.push(`frames: ${name}: a median of ${median.toFixed(1)} ms`);
    } catch (error) {
      problems.push(`frames: ${name}: ${error.message}`);
    }
    await context.close();
  }

  const page = await browser.newPage();
  const sizes = { js: 0, css: 0 };
  const bodies = [];
  page.on('response', (response) => {
    const [, kind] = /\.(js|css)$/.exec(new URL(response.url()).pathname) ?? [];
    if (kind) bodies.push(response.body().then((body) => (sizes[kind] += gzipSync(body).length)));
  });
  await page.goto(WEB_URL + chat(1));
  await page.waitForFunction(() => document.querySelector('[role=log]'));
  await page.waitForLoadState('networkidle');
  await Promise.all(bodies);
  console.error(
    `first page of a session: ${sizes.js} bytes of scripts and ${sizes.css} of styles, compressed`,
  );
  await browser.close();
  return problems;
}

if (process.argv[1] === import.meta.filename) {
  const problems = await measureFrames();
  for (const problem of problems) console.error(problem);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
