/**
 * Started by `e2e/desktop-browser.sh`, as root of a fresh machine. Installs what a machine gets, and then plays
 * an agent, which uses the command, and a person, who uses the keyboard of the desktop.
 */
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { Desktop, type DesktopOptions } from '../../../apps/runtime/src/desktop/desktop.ts';
import { listeners } from '../../../apps/runtime/src/listening-ports.ts';
import {
  AGENT_BROWSER_COMMAND,
  DESKTOP_INSTALLER,
  desktopEnv,
} from '../../../packages/compute-adapters/src/desktop-install.ts';
import { RfbClient } from '../../../packages/testing/src/rfb-client.ts';

const DIRECTORY = '/run/yoke-desktop';
const SITE = 'http://127.0.0.1:8080';
const ENTER = 0xff0d;

function install(): void {
  for (const directory of ['/opt/yoke/desktop', DIRECTORY]) mkdirSync(directory, { recursive: true });
  spawnSync('install', ['-d', '-o', 'yoke', '-g', 'yoke', '-m', '0700', `${DIRECTORY}/user`]);
  spawnSync('mkfifo', [`${DIRECTORY}/request`]);
  writeFileSync('/opt/yoke/desktop/command', AGENT_BROWSER_COMMAND);
  chmodSync('/opt/yoke/desktop/command', 0o755);
  writeFileSync('/opt/yoke/desktop/browser.json', '{}\n');
  symlinkSync(process.execPath, '/opt/yoke/desktop/node');
  symlinkSync('/opt/yoke/desktop/command', '/usr/local/bin/agent-browser');
  symlinkSync(`${DIRECTORY}/user/open`, '/usr/local/bin/xdg-open');
  const value = desktopEnv({ desktop: 'always' });
  const named = (...names: string[]) => names.map((name) => value[name] ?? '');
  const versions = [
    ...named('FIREFOX_VERSION', 'FIREFOX_URL', 'FIREFOX_SHA_X64', 'FIREFOX_SHA_ARM64'),
    ...named('CHROME_VERSION', 'CHROME_URL', 'CHROME_SHA_X64', 'CHROME_SHA_ARM64'),
  ];
  let script = DESKTOP_INSTALLER;
  // A machine from before, which has no other browser.
  if (process.env['KEPT'] === 'firefox') script = script.replace('&& chromium_family;', '&& false;');
  writeFileSync('/tmp/install.sh', script);
  const since = Date.now();
  const { status, stdout, stderr } = spawnSync('sh', ['/tmp/install.sh', DIRECTORY, 'always', ...versions], {
    encoding: 'utf8',
    // After a failure it waits to be asked again.
    timeout: 600_000,
  });
  const log = `${stdout}${stderr}`;
  const notes = log.split('\n').filter((line) => /^timing|sandbox|checksum|could not/.test(line));
  note(`installed in ${seconds(since)} s: ${notes.join(', ')}`);
  note(readFileSync(`${DIRECTORY}/browser`, 'utf8').trim());
  assert.equal(status, 0, log.slice(-2_000));
}

const note = (text: string): void => {
  console.log(`  ${text}`);
};
const seconds = (since: number): string => ((Date.now() - since) / 1000).toFixed(1);
const commandOf = (pid: string): string => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
  } catch {
    return '';
  }
};
const processes = (): { pid: string; command: string }[] =>
  readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .map((pid) => ({ pid, command: commandOf(pid) }));
const PROFILE = '/home/yoke/.config/session-browser';
/** The first process of the browser. */
const browserProcess = () =>
  processes().find(
    ({ command }) => command.includes(`--user-data-dir=${PROFILE}`) && !command.includes('--type='),
  );
const firefox = () => processes().find(({ command }) => /^(\S*\/)?firefox /.test(command));
const controller = () => processes().filter(({ command }) => /^\S*\/agent-browser( |$)/.test(command));

interface Beat {
  page: string;
  load: string;
  webdriver: boolean;
  typed: string | null;
  cookie: string;
}
const beats: Beat[] = [];
const posts: string[] = [];

/** A sign-in with a state that counts once, a cookie until the browser is closed, and a form that is sent. */
function serve(): void {
  const states = new Set<string>();
  const beat = `<script>const load=Math.random();const say=()=>fetch('/beat',{method:'POST',body:JSON.stringify({
    page:location.pathname,load,webdriver:navigator.webdriver,typed:document.querySelector('input')?.value??null,
    cookie:document.cookie})});setInterval(say,200);say()</script>`;
  createServer((request, response) => {
    const url = new URL(request.url ?? '/', SITE);
    let body = '';
    request.on('data', (bytes: Buffer) => (body += bytes.toString()));
    request.on('end', () => {
      const page = (html: string) => {
        response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
        response.end(`<!doctype html><title>${url.pathname}</title>${html}${beat}`);
      };
      if (url.pathname === '/beat') {
        beats.push(JSON.parse(body) as Beat);
        response.end();
      } else if (url.pathname === '/start') {
        const state = randomUUID();
        states.add(state);
        const cookies = [`visit=${state.slice(0, 8)}`, `kept=${state.slice(0, 8)}; max-age=86400`];
        response.writeHead(302, { location: `/signin?state=${state}`, 'set-cookie': cookies });
        response.end();
      } else if (url.pathname === '/signin') {
        if (!states.delete(url.searchParams.get('state') ?? '')) page('<h1>This link was used already</h1>');
        else page('<form method=post action=/welcome><input id=name name=name autofocus></form>');
      } else if (url.pathname === '/welcome') {
        posts.push(body);
        page(`<h1>Welcome</h1>`);
      } else page(`<h1>${url.pathname}</h1>`);
    });
  }).listen(8080, '127.0.0.1');
}

/** What a page says of itself from now on. */
async function pageSays(page: string): Promise<Beat> {
  const from = beats.length;
  for (let waited = 0; waited < 20_000; waited += 50) {
    const found = beats.slice(from).find((beat) => beat.page === page);
    if (found) return found;
    await sleep(50);
  }
  throw new Error(`the page ${page} says nothing. Last: ${JSON.stringify(beats.at(-1))}`);
}
async function eventually(what: string, check: () => boolean): Promise<void> {
  for (let waited = 0; !check(); waited += 50) {
    if (waited >= 20_000) throw new Error(`waited in vain for ${what}`);
    await sleep(50);
  }
}

const agent = (...args: string[]): Promise<{ code: number; text: string; ms: number }> =>
  new Promise((resolve) => {
    const since = Date.now();
    execFile('agent-browser', args, { encoding: 'utf8', timeout: 120_000 }, (error, stdout, stderr) => {
      resolve({
        code: error ? Number(error.code) : 0,
        text: `${stdout}${stderr}`.trim(),
        ms: Date.now() - since,
      });
    });
  });
async function did(...args: string[]): Promise<string> {
  const { code, text, ms } = await agent(...args);
  assert.equal(code, 0, `agent-browser ${args.join(' ')}: ${text}`);
  note(`agent-browser ${args.join(' ').slice(0, 60)}: ${String(ms)} ms`);
  return text;
}

async function main(): Promise<void> {
  console.log('install');
  install();
  process.setgid?.('yoke');
  process.setuid?.('yoke');
  const env = { PATH: process.env['PATH'] ?? '', HOME: '/home/yoke', LANG: 'C.UTF-8' };
  Object.assign(process.env, env);
  process.chdir('/home/yoke');
  serve();
  const options = {
    ...{ mode: 'on_demand' as const, installerDir: DIRECTORY, workdir: () => '/home/yoke', env: () => env },
    log: { ...console, info: () => undefined } as unknown as DesktopOptions['log'],
  };
  let desktop = new Desktop(options);
  await desktop.enableBrowser();
  const isChromium = !readFileSync(`${DIRECTORY}/browser`, 'utf8').includes('firefox');

  console.log('an agent begins a sign-in');
  desktop.turnStarted();
  await did('open', `${SITE}/start`);
  await did('fill', '#name', 'half');
  const driven = await pageSays('/signin');
  assert.equal(driven.typed, 'half');
  note(`navigator.webdriver while the agent is attached: ${String(driven.webdriver)}`);
  assert.equal(desktop.browserState?.driving, true);
  const port = desktop.browserPort;
  assert.ok(port);
  const open = listeners().map((found) => found.port);
  note(`listening: ${open.join(' ')}; the port of the browser is ${String(port)}`);
  if (isChromium) {
    const { pid, command } = browserProcess() ?? assert.fail('no browser');
    assert.doesNotMatch(
      processes()
        .map((found) => found.command)
        .join('\n'),
      /--no-sandbox|--disable-setuid/,
    );
    const renderer = processes().find((found) => found.command.includes('--type=renderer'));
    assert.ok(renderer);
    assert.match(readFileSync(`/proc/${renderer.pid}/status`, 'utf8'), /^Seccomp:\t2$/m);
    note(`process ${pid}: ${command.trim().split(' ').slice(1).join(' ')}`);
  }

  console.log('a person takes the browser, goes on in the same page, and sends the form');
  const person = desktop.holdBrowser();
  const { input, output } = await desktop.connect({ viewOnly: false, clipboard: true }, () => undefined);
  const screen = new RfbClient((bytes) => input.write(bytes));
  output.on('data', (bytes: Buffer) => {
    screen.receive(bytes);
  });
  await eventually('the picture', () => screen.updates > 0);
  const since = Date.now();
  person.hold(true);
  if (isChromium) {
    await eventually('the controller to be gone', () => controller().length === 0);
    note(`nothing of the agent is attached after ${String(Date.now() - since)} ms`);
  }
  const waiting = agent('tab');
  if (isChromium) {
    for (const letter of ' done') screen.press(letter.charCodeAt(0));
    await eventually('what the person typed', () => beats.at(-1)?.typed === 'half done');
    const held = await pageSays('/signin');
    assert.equal(held.load, driven.load, 'the page was loaded again');
    note(`navigator.webdriver for the person: ${String(held.webdriver)}`);
    screen.press(ENTER);
    await eventually('the form', () => posts.length === 1);
    await pageSays('/welcome');
    note(`the person sent: ${posts.join()}`);
  }
  spawn('xdg-open', [`${SITE}/link`], { stdio: 'ignore' }).unref();
  await pageSays('/link');
  note('a link of a program opened as a tab meanwhile');
  if (isChromium) assert.equal(controller().length, 0);

  console.log('the person hands it back');
  const from = Date.now();
  person.hold(false);
  const { code, text } = await waiting;
  note(
    `the waiting command went on after ${String(Date.now() - from)} ms: ${String(code)} ${text.split('\n').at(-1) ?? ''}`,
  );
  assert.equal(code, 0, text);
  const tabs = await did('tab');
  if (isChromium) assert.match(tabs, /\/welcome/);
  const cookies = await did('eval', 'document.cookie');
  assert.match(cookies, /visit=.*kept=|kept=.*visit=/);

  console.log('two commands at once, after a crash');
  if (isChromium) process.kill(Number(browserProcess()?.pid), 'SIGKILL');
  else process.kill(Number(firefox()?.pid), 'SIGKILL');
  await eventually('the end of the browser', () => desktop.browserPort === undefined);
  const both = await Promise.all([agent('open', `${SITE}/after-crash`), agent('tab')]);
  assert.deepEqual(
    both.map(({ code }) => code),
    [0, 0],
    both.map(({ text }) => text).join('\n'),
  );
  note(`there again after ${String(both[0].ms)} ms`);
  if (isChromium) {
    const running = processes().filter(
      ({ command }) => command.includes(`--user-data-dir=${PROFILE}`) && !command.includes('--type='),
    );
    assert.equal(running.length, 1);
  }

  console.log('a person types a command, and no turn runs');
  desktop.turnEnded();
  await did('tab');
  if (isChromium) {
    const typed = Date.now();
    assert.equal(controller().length, 1);
    assert.ok(!controller()[0]?.command.includes('--cdp'), 'what stays attached looks like a command');
    // A command that runs longer than the limit is left alone.
    const long = agent('wait', '70000');
    await sleep(65_000);
    assert.ok(controller().some(({ command }) => command.includes('--cdp')));
    note(`a long command: ${JSON.stringify(await long)}`);
    const driving = () => desktop.browserState?.driving;
    assert.equal(driving(), true);
    while (controller().length > 0 && Date.now() - typed < 180_000) await sleep(250);
    assert.equal(controller().length, 0);
    assert.equal(driving(), false);
    note(`nothing is attached ${seconds(typed)} s after it was typed`);
    await pageSays('/after-crash');
  }

  console.log('the machine is paused and woken');
  await did('open', `${SITE}/start`);
  const before = (await pageSays('/signin')).cookie;
  desktop.turnEnded();
  const closing = Date.now();
  await desktop.close();
  note(`closed in ${String(Date.now() - closing)} ms`);
  desktop = new Desktop(options);
  await desktop.enableBrowser();
  await did('open', `${SITE}/woken`);
  const after = (await pageSays('/woken')).cookie;
  note(`cookies before ${before}, after ${after}`);
  // The older one is not asked to close, and forgets what is a few seconds old.
  if (isChromium)
    for (const cookie of before.split('; ')) assert.ok(after.includes(cookie), `lost ${cookie}`);

  console.log('a setting takes the browser from agents');
  desktop.turnEnded();
  desktop.letAgentBrowse(false);
  await eventually('a browser without a port', () => {
    const command = isChromium ? browserProcess()?.command : firefox()?.command;
    return desktop.browserPort === undefined && command !== undefined && !command.includes('debugging');
  });
  spawn('xdg-open', [`${SITE}/person`], { stdio: 'ignore' }).unref();
  note(`navigator.webdriver without a port: ${String((await pageSays('/person')).webdriver)}`);
  assert.match((await agent('tab')).text, /do not let agents/);

  const memory = processes()
    .filter(({ command }) => /chrom|firefox/.test(command))
    .map(({ pid }) => {
      try {
        return Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0);
      } catch {
        return 0;
      }
    });
  note(`the browser takes ${String(Math.round(memory.reduce((sum, kb) => sum + kb, 0) / 1024))} MB`);
  assert.ok(existsSync(DIRECTORY));
  output.destroy();
  await desktop.close();
  console.log('all of it works');
  process.exit(0);
}

await main();
