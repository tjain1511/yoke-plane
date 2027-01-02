import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { AgentProcesses, shownCommand, WORKDIR_VARIABLE } from './processes.ts';

const children: ChildProcess[] = [];
afterEach(() => {
  for (const { pid } of children.splice(0)) {
    try {
      if (pid !== undefined) process.kill(-pid, 'SIGKILL');
    } catch {
      // It has ended.
    }
  }
});

/** As a harness starts a command: in a shell and a process group of its own. */
function start(command: string, workdir: string, env: Record<string, string> = {}): ChildProcess {
  const child = spawn('/bin/sh', ['-c', command], {
    ...{ detached: true, stdio: 'ignore' },
    env: { PATH: process.env['PATH'], [WORKDIR_VARIABLE]: workdir, ...env },
  });
  children.push(child);
  return child;
}
/** Each test has a place of its own, so that they do not see each other's. */
let number = 0;
const place = () => `/tests/${String(process.pid)}/${String(number++)}`;
const commands = async (processes: AgentProcesses) => (await processes.list()).map(({ command }) => command);

it('shows the command and not the shell around it', () => {
  expect(shownCommand(['/bin/bash', '-c', 'pnpm dev'])).toBe('pnpm dev');
  expect(shownCommand(['bash', '-lc', 'pnpm dev'])).toBe('pnpm dev');
  expect(shownCommand(['node', 'server.js', '-c', 'x'])).toBe('node server.js -c x');
  const wrapped = `source /tmp/s.sh && eval 'echo '"'"'hi'"'"'' < /dev/null && pwd -P >| /tmp/cwd`;
  expect(shownCommand(['/bin/zsh', '-c', '-l', wrapped])).toBe(`echo 'hi'`);
  expect(shownCommand(['/bin/zsh', '-c', wrapped])).toBe(`echo 'hi'`);
});

describe.runIf(process.platform === 'linux')('what a harness left running', () => {
  it('is a group of processes, with its ports, its directory and when it began', async () => {
    const workdir = place();
    const serve = `require('node:net').createServer().listen(0, '127.0.0.1')`;
    start(`node -e "${serve}"; true`, workdir);
    start('sleep 60; true', place());
    const processes = new AgentProcesses(workdir, 0);
    await expect
      .poll(async () => (await processes.list())[0]?.ports, { timeout: 15_000 })
      .toEqual([expect.any(Number)]);
    const [found, ...others] = await processes.list();
    expect(others).toEqual([]);
    // It is the one of that server: somebody answers there.
    const client = connect(found?.ports[0] ?? 0, '127.0.0.1');
    await once(client, 'connect');
    client.destroy();
    expect(found).toMatchObject({ cwd: process.cwd(), command: `node -e "${serve}"; true` });
    expect(found?.memoryBytes).toBeGreaterThan(1_000_000);
    expect(Math.abs(Date.parse(found?.startedAt ?? '') - Date.now())).toBeLessThan(20_000);
  }, 20_000);

  it('says whether it hangs on a harness that runs', async () => {
    const workdir = place();
    const harness = start('sh -c "sleep 62; true"; true', workdir);
    start('sleep 63; true', workdir);
    const processes = new AgentProcesses(workdir, 0, (pid) => pid === harness.pid);
    await expect.poll(() => processes.list()).toHaveLength(2);
    const found = (await processes.list()).map(({ command, attached }) => [command, attached]);
    expect(found.sort()).toEqual([
      ['sh -c "sleep 62; true"; true', true],
      ['sleep 63; true', false],
    ]);
  });

  it('is not listed while it can still be a step of the agent', async () => {
    const workdir = place();
    start('sleep 60; true', workdir);
    await expect.poll(() => commands(new AgentProcesses(workdir, 0))).toHaveLength(1);
    expect(await commands(new AgentProcesses(workdir))).toEqual([]);
  });

  it('is found when nothing connects it to its harness any more, and ends with all that it started', async () => {
    const workdir = place();
    start('(sleep 61; true) & exit 0', workdir);
    const processes = new AgentProcesses(workdir, 0);
    await expect.poll(async () => (await processes.list()).length).toBe(1);
    const [found] = await processes.list();
    expect(await processes.end(found?.id ?? '')).toBe(true);
    expect(await processes.list()).toEqual([]);
    expect(await processes.end(found?.id ?? '')).toBe(false);
  });

  it('is ended also when it does not want to', async () => {
    const workdir = place();
    const directory = mkdtempSync(join(tmpdir(), 'yoke-processes-'));
    onTestFinished(() => {
      rmSync(directory, { recursive: true });
    });
    const child = start(`trap '' TERM; : >${directory}/deaf; while true; do sleep 1; done`, workdir);
    const processes = new AgentProcesses(workdir, 0);
    // Before that it would end at the first word.
    await expect.poll(() => existsSync(join(directory, 'deaf')), { timeout: 10_000 }).toBe(true);
    const [found] = await processes.list();
    const exit = once(child, 'exit');
    expect(await processes.end(found?.id ?? '')).toBe(true);
    expect((await exit)[1]).toBe('SIGKILL');
  }, 15_000);

  it('never ends another process that got the same number, or the runtime', async () => {
    const workdir = place();
    const child = start('sleep 60; true', workdir);
    const processes = new AgentProcesses(workdir, 0);
    await expect.poll(() => processes.list()).toHaveLength(1);
    expect(await processes.end(`${String(child.pid)}-1`)).toBe(false);
    expect(await processes.end(`${String(process.pid)}-1`)).toBe(false);
    expect(child.exitCode).toBeNull();
    // In the group of this very process, as a harness that does not make one starts it.
    const near = spawn('sleep', ['62'], {
      env: { PATH: process.env['PATH'], [WORKDIR_VARIABLE]: workdir },
      stdio: 'ignore',
    });
    await expect.poll(() => commands(processes)).toContain('sleep 62');
    const found = (await processes.list()).find(({ command }) => command === 'sleep 62');
    const exit = once(near, 'exit');
    expect(await processes.end(found?.id ?? '')).toBe(true);
    await exit;
  });

  it('does not show what its environment keeps secret', async () => {
    const workdir = place();
    start('sleep 60; echo synthetic-token-value', workdir, { API_TOKEN: 'synthetic-token-value' });
    const processes = new AgentProcesses(workdir, 0);
    await expect.poll(() => commands(processes)).toEqual(['sleep 60; echo [redacted]']);
  });
});
