// What scripts share that drive the real app in a real browser. Pictures go to /tmp/walk-through.
/* global axe */
import { once } from 'node:events';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { connect, createServer } from 'node:net';
import { chromium } from 'playwright';
import sharp from 'sharp';

export const WEB_URL = process.env.WEB_URL ?? 'http://127.0.0.1:5173';
const OUT = '/tmp/walk-through';
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
/** Longer than anything takes that has no machine to start. */
const PROMPT = 15_000;

mkdirSync(OUT, { recursive: true });
export const problems = [];

/** The addresses in redirects are the ones on a developer's machine. */
async function forward(port, host) {
  const server = createServer((client) => {
    const service = connect(port, host);
    client.pipe(service).pipe(client);
    client.on('close', () => service.destroy()).on('error', () => service.destroy());
    service.on('close', () => client.destroy()).on('error', () => client.destroy());
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

/** What a page is to report at the moment. Everything else that it reports is a problem. */
const expecting = new Map();
/** Takes the messages for which `isExpected` is true, until the returned function is called. */
export function expectMessages(page, isExpected) {
  expecting.set(page, isExpected);
  return () => expecting.delete(page);
}

/** A browser of one person, with nothing shared with the others. */
export async function open(browser, user, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    ...options,
  });
  context.setDefaultTimeout(PROMPT);
  const page = await context.newPage();
  // Stands in for the system font of a real desktop.
  await page.addInitScript(() => {
    globalThis.addEventListener('DOMContentLoaded', () => {
      const style = globalThis.document.createElement('style');
      style.textContent = ':root { --font-family-sans: Inter; }';
      globalThis.document.head.append(style);
    });
  });
  page.on('console', (message) => {
    if (expecting.get(page)?.(message)) return;
    // Being signed out, and a session that someone may not see, are answers of the api.
    // Pictures of what is drawn with WebGL are slow, which it says too.
    // The terminal says when it drew slowly, which a busy computer makes it do.
    // The client of the desktop reads its canvas when the size changes, about which there is advice.
    const expected =
      /status of (401|404)|GPU stall due to ReadPixels|^task queue exceeded allotted deadline|^Canvas2D: Multiple readback operations using getImageData are faster/.test(
        message.text(),
      );
    if (['error', 'warning'].includes(message.type()) && !expected) {
      problems.push(`${user}: console: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => problems.push(`${user}: ${error.message}`));
  return page;
}

export async function signIn(browser, user) {
  const page = await open(browser, user);
  await page.goto(`${WEB_URL}/o/acme/sessions`);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/127\.0\.0\.1:5556/);
  await page.locator('input[name=login]').fill(`${user}@example.test`);
  await page.locator('input[name=password]').fill('password');
  await page.locator('button[type=submit]').click();
  await page.waitForURL(`${WEB_URL}/o/acme/sessions`);
  await page.getByRole('heading', { level: 1, name: 'All sessions' }).waitFor();
  return page;
}

/**
 * Takes a picture and checks the accessibility of what is on it. `ignored` names rules that a page breaks
 * which is not ours.
 */
export async function look(page, name, scope = 'html', ignored = []) {
  await page.evaluate(() => globalThis.document.fonts.ready);
  await page.waitForTimeout(400);
  // What is half faded in or out has too little contrast. What moves for ever is not waited for.
  await page
    .waitForFunction(
      () =>
        globalThis.document
          .getAnimations()
          .every(
            (one) => one.playState !== 'running' || one.effect?.getComputedTiming().endTime === Infinity,
          ),
      undefined,
      { timeout: 5_000 },
    )
    .catch(() => undefined);
  // Not as a script tag, which the policy of a page may forbid.
  await page.evaluate(AXE);
  const violations = await page.evaluate(
    async ({ scope, rules }) =>
      // Without what is in frames: those are pages of an agent, which nothing of ours gets into.
      (await axe.run(scope, { rules, iframes: false })).violations,
    { scope, rules: Object.fromEntries(ignored.map((rule) => [rule, { enabled: false }])) },
  );
  for (const { id, nodes } of violations) {
    for (const node of nodes) problems.push(`${name}: ${id}: ${node.html}\n    ${node.failureSummary}`);
  }
  const pixels = await page.screenshot({ animations: 'disabled' });
  // 256 colours are enough here and make the committed files much smaller.
  await sharp(pixels).png({ palette: true }).toFile(`${OUT}/${name}.png`);
}

/** What is on the screen of the open terminal. It is only drawn, unless a screen reader asks for it. */
export async function readTerminal(page) {
  const terminal = page.getByRole('region', { name: 'Terminal' });
  await terminal.locator('.xterm-helper-textarea:focus').waitFor({ state: 'attached' });
  await terminal.getByRole('button', { name: 'Terminal options' }).click();
  const choice = page.getByRole('menuitemcheckbox', { name: /^Screen reader/ });
  if ((await choice.getAttribute('aria-checked')) === 'false') await choice.click();
  if (await choice.isVisible()) await page.keyboard.press('Escape');
  await choice.waitFor({ state: 'detached' });
  await terminal.locator('.xterm-helper-textarea:focus').waitFor({ state: 'attached' });
  return terminal.locator('.xterm-accessibility-tree');
}

export const done = (what) => console.error(`ok: ${what}`);
/** The page itself. The sidebar beside it also names sessions. */
export const content = (page) => page.getByRole('main');
export const log = (page) => page.getByRole('log', { name: 'Conversation' });
export const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });

export async function send(page, text) {
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await button(page, 'Send').click();
}
/** Chooses one from the menu of a composer, for a new session or in one. */
export async function chooseMode(page, name) {
  await page.getByRole('button', { name: /^Permission mode:/ }).click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
  await page.getByRole('button', { name: `Permission mode: ${name}` }).waitFor();
}
/** Chooses the harness of a new session, and one of its models if one is named. */
export async function chooseAgent(page, harness, model) {
  await button(page, /^Agent:/).click();
  await page.getByRole('group', { name: 'Harness' }).getByRole('menuitemradio', { name: harness }).click();
  if (model) await page.getByRole('menuitemradio', { name: model }).click();
  else await page.keyboard.press('Escape');
}

/** Starts a session from the page for it. `prepare` can choose something before the message is written. */
export async function startSession(
  page,
  message,
  { org = 'acme', title, connectors = [], secrets = [], prepare, picture } = {},
) {
  await page.goto(`${WEB_URL}/o/${org}/new`);
  await prepare?.();
  if (secrets.length > 0) {
    await button(page, /^Connections:/).click();
    for (const name of secrets) await page.getByRole('checkbox', { name }).click();
    await page.keyboard.press('Escape');
  }
  if (connectors.length > 0) {
    await button(page, /^Connectors:/).click();
    for (const name of connectors) await page.getByRole('checkbox', { name }).click();
    await page.keyboard.press('Escape');
  }
  const input = page.getByRole('textbox', { name: 'Message' });
  await input.fill(message);
  if (picture) await look(page, picture);
  await input.press('Enter');
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  if (title) await rename(page, title);
}

/** Gives the open session another name than its first message has. */
export async function rename(page, title) {
  await button(page, 'Rename').click();
  const field = page.getByRole('textbox', { name: 'Title' });
  await field.fill(title);
  await field.press('Enter');
  await page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
}

/** Tells the MCP server of the tests which tokens to accept, and whose they are. */
export async function acceptTokens(accounts) {
  const response = await fetch('http://marker-http:8717/admin/tokens', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-admin-token': 'synthetic-admin-token' },
    body: JSON.stringify({
      tokens: Object.fromEntries(Object.entries(accounts).map(([account, token]) => [token, { account }])),
    }),
  });
  if (!response.ok) throw new Error(`the marker server answered with ${response.status}`);
}

/** Adds that server as the connector "Marker", from the first step to the list of its tools. */
export async function addMarkerConnector(page, { access, token, picture }) {
  const proceed = () => button(page, 'Continue').click();
  await page.goto(`${WEB_URL}/o/acme/settings/connectors/new`);
  await page.getByRole('radio', { name: access }).click();
  await proceed();
  await page.getByRole('textbox', { name: 'Address' }).fill('http://marker-http:8717/mcp');
  await proceed();
  await page.getByRole('radio', { name: 'Bearer token' }).click();
  await proceed();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Marker');
  if (picture) await look(page, picture);
  await button(page, 'Create connector').click();
  await page.getByLabel(/^Your credential/).fill(token);
  await proceed();
  await button(page, 'Refresh tools').click();
  await page.getByRole('heading', { name: 'Marker is ready' }).waitFor();
}

/** Asks the api as the person who is signed in, for what no page is about here. */
export const call = (page, method, path, body) =>
  page.evaluate(
    async ([method, path, body]) => {
      const { csrfToken } = await (await fetch('/api/v1/me')).json();
      const response = await fetch(`/api/v1/orgs/acme${path}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-csrf-token': csrfToken,
          'idempotency-key': globalThis.crypto.randomUUID(),
        },
        ...(body && { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
      return response.status === 204 ? null : response.json();
    },
    [method, path, body],
  );

/** Everything the conversation shows, without what counts down or animates. */
export const shown = async (page) => (await log(page).innerText()).replace(/\s+/g, ' ').trim();

/** Runs a script in a browser, takes pictures of what was open when it failed, and reports. */
export async function run(walk) {
  // The identity provider, and the pages of ports.
  const forwarded = await Promise.all([forward(5556, 'idp'), forward(8080, 'api')]);
  const browser = await chromium.launch();
  try {
    await walk(browser);
  } catch (error) {
    problems.push(error.stack);
    // What was on screen when it went wrong.
    const pages = browser.contexts().flatMap((context) => context.pages());
    for (const [index, page] of pages.entries()) {
      await page.screenshot({ path: `${OUT}/failed-${index}.png` }).catch(() => undefined);
    }
  }
  await browser.close();
  for (const server of forwarded) server.close();

  for (const problem of problems) console.error(problem);
  console.error(problems.length === 0 ? 'No problems found' : `${problems.length} problems found`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
