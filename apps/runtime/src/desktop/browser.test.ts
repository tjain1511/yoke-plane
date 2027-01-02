import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { SessionBrowser } from './browser.ts';

it('tells an agent to come back while the browser is being installed, and lets a link wait', async () => {
  const root = await mkdtemp(join(tmpdir(), 'yoke-browser-'));
  await mkdir(join(root, 'user'));
  await writeFile(join(root, 'browser'), 'installing');
  await writeFile(
    join(root, 'firefox'),
    "#!/bin/sh\necho 'WebDriver BiDi listening on ws://127.0.0.1:44556' >&2\nexec sleep 600\n",
    { mode: 0o755 },
  );
  const browser = new SessionBrowser(300);
  onTestFinished(async () => {
    await browser.close();
    await rm(root, { recursive: true, force: true });
  });
  await browser.listen(root, () => Promise.resolve({ PATH: `${root}:/bin:/usr/bin`, HOME: root }));
  const ask = async (request: object) => {
    const socket = connect(join(root, 'user/browser.sock'));
    socket.write(`${JSON.stringify(request)}\n`);
    let result = '';
    for await (const bytes of socket) result += String(bytes);
    return result;
  };
  const link = ask({ kind: 'open', text: 'https://example.test/' });
  expect(await ask({ kind: 'use' })).toBe('starting');
  await writeFile(join(root, 'browser'), 'ready');
  expect(await link).toBe('44556');
  expect(await ask({ kind: 'use' })).toBe('44556');
});

/** In the place of Chromium: one process for a profile, which takes the links of others and then goes on. */
const STAND_IN = `#!/bin/sh
echo "$*" >>"$HOME/launches"
for argument; do
  case "$argument" in
    --user-data-dir=*) profile=\${argument#*=} ;;
    --remote-debugging-port=*) port=\${argument#*=} ;;
  esac
done
holder=$(readlink "$profile/SingletonLock")
if [ -n "$holder" ]; then
  if kill -0 "\${holder##*-}" 2>/dev/null; then exit 0; fi
  exit 21
fi
mkdir -p "$profile"
ln -s "here-$$" "$profile/SingletonLock"
trap 'rm "$profile/SingletonLock"; echo closed >>"$HOME/launches"; kill $!; exit 0' TERM
if [ -n "$port" ]; then echo "DevTools listening on ws://127.0.0.1:$port/devtools/browser/x" >&2; fi
sleep 600 &
wait
`;

const NOT_IDLE = { ms: 60_000, isBusy: (): boolean => false };
async function chromium({ waitMs = 5_000, agent = true, idle = NOT_IDLE } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'yoke-browser-'));
  await mkdir(join(root, 'user'));
  await writeFile(join(root, 'chromium'), STAND_IN, { mode: 0o755 });
  await writeFile(join(root, 'browser'), `ready chromium ${join(root, 'chromium')}\n`);
  const detach = vi.fn();
  const browser = new SessionBrowser(waitMs, detach, idle);
  browser.agentMayUse = agent;
  onTestFinished(async () => {
    await browser.close();
    await rm(root, { recursive: true, force: true });
  });
  await browser.listen(root, () => Promise.resolve({ PATH: '/bin:/usr/bin', HOME: root }));
  const ask = async (request: object) => {
    const socket = connect(join(root, 'user/browser.sock'));
    socket.write(`${JSON.stringify(request)}\n`);
    let result = '';
    for await (const bytes of socket) result += String(bytes);
    return result;
  };
  const launches = async () => (await readFile(join(root, 'launches'), 'utf8')).trim().split('\n');
  return { root, browser, ask, launches, detach, profile: join(root, '.config/session-browser') };
}

it('starts one Chromium, with a port of its own and its sandbox, and hands it every link', async () => {
  const { browser, ask, launches, profile } = await chromium();
  const link = `https://example.test/?state=${'x'.repeat(20_000)}`;
  const [first, second, opened] = await Promise.all([
    ask({ kind: 'use' }),
    ask({ kind: 'use' }),
    ask({ kind: 'open', text: link }),
  ]);
  expect(Number(first)).toBeGreaterThan(0);
  expect([second, opened]).toEqual([first, 'opened']);
  expect(browser.port).toBe(Number(first));
  const lines = await launches();
  const starts = lines.filter((line) => line.includes('--remote-debugging-port'));
  expect(starts).toHaveLength(1);
  expect(starts[0]).toContain(`--user-data-dir=${profile} `);
  // With `0` Chromium tells pages that it is automated, also while nobody is attached.
  expect(starts[0]).toContain(`--remote-debugging-port=${first}`);
  expect(starts[0]).not.toContain('sandbox');
  expect(lines.filter((line) => line.endsWith(link))).toHaveLength(1);
  // What is no address of a page never becomes an argument.
  expect(await ask({ kind: 'open', text: '--remote-debugging-address=0.0.0.0' })).toBe('opened');
  expect((await launches()).join()).not.toContain('0.0.0.0');
});

it('lets go of it while a person has it, and when the turn is over', async () => {
  const { browser, ask, detach } = await chromium({ waitMs: 300 });
  const port = await ask({ kind: 'use' });
  expect(browser.shared.state.driving).toBe(true);
  expect(detach).not.toHaveBeenCalled();
  const person = {};
  browser.shared.take(person);
  expect(detach).toHaveBeenCalled();
  expect(await ask({ kind: 'use' })).toBe('held');
  // The same one goes on for the person, also with links of programs.
  expect(await ask({ kind: 'open', text: 'https://example.test/' })).toBe('opened');
  expect(browser.port).toBe(Number(port));
  browser.shared.handBack(person);
  expect(await ask({ kind: 'use' })).toBe(port);
  detach.mockClear();
  browser.shared.forget();
  expect(detach).toHaveBeenCalledTimes(1);
});

it('lets go of it a while after the last command when no turn runs', async () => {
  let busy = true;
  const { browser, ask, detach } = await chromium({ idle: { ms: 120, isBusy: () => busy } });
  const later = () => new Promise((resolve) => setTimeout(resolve, 400));
  const port = await ask({ kind: 'use' });
  // A command that still waits for a page.
  await later();
  expect([browser.shared.state.driving, detach.mock.calls.length]).toEqual([true, 0]);
  busy = false;
  await vi.waitFor(() => {
    expect(detach).toHaveBeenCalledTimes(1);
  }, 2_000);
  expect(browser.shared.state.driving).toBe(false);
  // The browser stays as it is, and the next command attaches again.
  busy = true;
  expect(await ask({ kind: 'use' })).toBe(port);
  // A turn that begins meanwhile keeps it, however long its agent thinks.
  browser.turnStarted();
  busy = false;
  await later();
  await ask({ kind: 'use' });
  await later();
  expect([browser.shared.state.driving, detach.mock.calls.length]).toEqual([true, 1]);
  browser.turnEnded();
  expect(detach).toHaveBeenCalledTimes(2);
});

it('has no port where the agent may not use it', async () => {
  const { browser, ask, launches } = await chromium({ agent: false });
  expect(await ask({ kind: 'open', text: '' })).toBe('opened');
  expect(await ask({ kind: 'use' })).toBe('off');
  expect(browser.port).toBeUndefined();
  expect((await launches()).join()).not.toContain('remote-debugging');
  browser.agentMayUse = true;
  const port = await ask({ kind: 'use' });
  expect(browser.port).toBe(Number(port));
  // Not under the hands of a person.
  const person = {};
  browser.shared.take(person);
  browser.agentMayUse = false;
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(browser.port).toBe(Number(port));
  browser.shared.handBack(person);
  await vi.waitFor(async () => {
    expect(browser.port).toBeUndefined();
    expect((await launches()).filter((line) => line !== 'closed')).toHaveLength(3);
  }, 5_000);
  expect((await launches()).at(-1)).not.toContain('remote-debugging');
});

it('starts again after a crash that left its lock', async () => {
  const { browser, ask, launches, profile } = await chromium();
  await mkdir(profile, { recursive: true });
  await symlink('another-computer-4194304', join(profile, 'SingletonLock'));
  await ask({ kind: 'use' });
  const pid = Number(await owner(profile));
  process.kill(pid, 'SIGKILL');
  await vi.waitFor(() => {
    expect(browser.port).toBeUndefined();
  }, 2_000);
  const port = await ask({ kind: 'use' });
  expect(browser.port).toBe(Number(port));
  await browser.close();
  // Ended by itself, and not killed, so that it could write what it had.
  expect((await launches()).at(-1)).toBe('closed');
});

const owner = async (profile: string) => (await readlink(join(profile, 'SingletonLock'))).split('-').at(-1);
