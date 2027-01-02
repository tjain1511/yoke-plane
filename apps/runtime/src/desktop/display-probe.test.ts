import { createServer, type Server } from 'node:net';
import { mkdir, rm } from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { DisplayProbe } from './display-probe.ts';

/** Far from the numbers that real displays take. */
const DISPLAY = `:${String(40_000 + (process.pid % 10_000))}`;
const PATH = `/tmp/.X11-unix/X${DISPLAY.slice(1)}`;
let server: Server | undefined;
let probe: DisplayProbe | undefined;

afterEach(async () => {
  probe?.close();
  server?.close();
  await rm(PATH, { force: true });
});

/** Answers as an X server does, `delayMs` late. */
async function display(delayMs: number, accepts = true): Promise<void> {
  await mkdir('/tmp/.X11-unix', { recursive: true });
  server = createServer((socket) => {
    let greeted = false;
    socket.on('error', () => undefined);
    socket.on('data', (data) => {
      if (!greeted) {
        greeted = true;
        expect(data).toHaveLength(12);
        const answer = Buffer.alloc(8 + 16);
        answer[0] = accepts ? 1 : 0;
        answer.writeUInt16LE(4, 6);
        socket.write(answer);
        return;
      }
      for (let at = 0; at < data.length; at += 4)
        setTimeout(() => socket.write(Buffer.alloc(32, 1)), delayMs);
    });
  });
  await new Promise<void>((resolve) => server?.listen(PATH, resolve));
}

it('measures how long the display takes, again and again on one connection', async () => {
  await display(30);
  probe = new DisplayProbe(DISPLAY);
  for (let round = 0; round < 3; round++) {
    const askedAt = performance.now();
    const ms = await probe.ask();
    expect(ms).toBeGreaterThanOrEqual(28);
    // Of this question, not since the connection began.
    expect(ms).toBeLessThanOrEqual(performance.now() - askedAt);
  }
  // Two questions at once would measure each other.
  const both = await Promise.all([probe.ask(), probe.ask()]);
  expect(both.filter((ms) => ms === null)).toHaveLength(1);
});

it('says nothing without a display, and when the display refuses', async () => {
  probe = new DisplayProbe(DISPLAY);
  expect(await probe.ask()).toBeNull();
  await display(0, false);
  expect(await probe.ask()).toBeNull();
});
