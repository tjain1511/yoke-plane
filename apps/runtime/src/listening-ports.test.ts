import { once } from 'node:events';
import { createServer, type Server } from 'node:net';
import type { ListeningPort } from '@yoke/contracts';
import { spawn } from 'node:child_process';
import { afterEach, expect, it } from 'vitest';
import { isBrowserControllerPort, parseListening, PortWatch } from './listening-ports.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it('reads what a loopback connection can reach', () => {
  const row = (local: string, state: string, inode: number) =>
    `   0: ${local} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${String(inode)} 1 0 100 0 0 10 0`;
  const table = [
    '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    row('0100007F:0BB8', '0A', 1), // 127.0.0.1:3000
    row('00000000:1F90', '0A', 2), // 0.0.0.0:8080
    row('0500000A:1F91', '0A', 3), // 10.0.0.5:8081
    row('0100007F:0BB9', '01', 4), // connected
    row('00000000000000000000000000000000:1435', '0A', 5), // [::]:5173
    row('00000000000000000000000001000000:1436', '0A', 6), // [::1]:5174
    row('0000000000000000FFFF00000100007F:1437', '0A', 7), // [::ffff:127.0.0.1]:5175
    row('B80D0120000000000000000001000000:1438', '0A', 8), // an address of its own
  ].join('\n');
  expect(parseListening(table)).toEqual([
    { port: 3000, inode: '1' },
    { port: 8080, inode: '2' },
    { port: 5173, inode: '5' },
    { port: 5174, inode: '6' },
    { port: 5175, inode: '7' },
  ]);
});

/**
 * This one and the next belong to this file alone. They cannot be left to the system: those that it gives out are
 * not reported.
 */
const PORT = 18_473;
const SERVE = `require('node:net').createServer().listen(${String(PORT)}, '127.0.0.1', () => console.log('up'))`;

async function until(check: () => boolean): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

it('recognizes the browser controller even when a port is requested manually', async () => {
  const child = spawn(process.execPath, ['-e', SERVE], {
    argv0: '/opt/yoke/desktop/agent-browser',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  cleanups.push(() => child.kill());
  await once(child.stdout, 'data');
  expect(isBrowserControllerPort(PORT)).toBe(true);
  expect(isBrowserControllerPort(PORT + 1)).toBe(false);
  child.kill();
  await once(child, 'exit');
});

it('reports a server with its program when it starts and when it stops, and not its own', async () => {
  const own: Server = createServer().listen(PORT + 1, '127.0.0.1');
  await once(own, 'listening');
  cleanups.push(() => own.close());
  const reports: ListeningPort[][] = [];
  const watch = new PortWatch({
    sharedHost: { workdir: '/nowhere' },
    pollMs: 50,
    onChange: (listening) => reports.push(listening),
  });
  watch.start();
  cleanups.push(() => {
    watch.stop();
  });
  const child = spawn(process.execPath, ['-e', SERVE], { stdio: ['ignore', 'pipe', 'inherit'] });
  cleanups.push(() => child.kill());
  await until(() => reports.length === 1);
  expect(reports).toEqual([[{ port: PORT, process: 'node' }]]);
  child.kill();
  await until(() => reports.length === 2);
  expect(reports[1]).toEqual([]);
});

it('does not report servers of other machines in the same system', async () => {
  // Its parent ends at once, so nothing ties it to this process but where it runs.
  const start = (cwd: string) => {
    const script = `${process.execPath} -e "${SERVE.replaceAll('"', '\\"')}" >/dev/null 2>&1 & echo $!`;
    const child = spawn('/bin/sh', ['-c', script], { cwd, stdio: ['ignore', 'pipe', 'ignore'] });
    return once(child.stdout, 'data').then(([pid]) => Number(String(pid)));
  };
  const theirs = await start('/usr');
  cleanups.push(() => {
    try {
      process.kill(theirs);
    } catch {
      // Gone already.
    }
  });
  const reports: ListeningPort[][] = [];
  const watch = (workdir: string) => {
    const one = new PortWatch({ sharedHost: { workdir }, pollMs: 50, onChange: (all) => reports.push(all) });
    one.start();
    cleanups.push(() => {
      one.stop();
    });
    return one;
  };
  const other = watch('/var');
  const same = watch('/usr');
  await until(() => same.listening.length > 0);
  expect(other.listening).toEqual([]);
});
