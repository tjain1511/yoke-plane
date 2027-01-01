// The hosted stack (deploy/compose/hosted.yaml) as somebody outside sees it: through its proxy, over
// TLS. e2e/hosted.sh runs one step at a time: `node hosted.mjs <step>`, the password on standard input.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { get as plainGet } from 'node:http';
import { connect } from 'node:net';
import { performance } from 'node:perf_hooks';
import { URL } from 'node:url';
import { chromium } from 'playwright';
import {
  button,
  content,
  done,
  log,
  look,
  open,
  problems,
  readTerminal,
  send,
  shown,
  startSession,
  WEB_URL,
} from './real-browser.mjs';

const { ADMIN_EMAIL, ORGANIZATION, METRICS_TOKEN, PORTS_HOST } = process.env;
const { host } = new URL(WEB_URL);
const HOME = `${WEB_URL}/o/${ORGANIZATION}/sessions`;
const STATE = '/tmp/signed-in.json';
const START = 60_000;

/** Sends the path as it is written. `fetch` would tidy it up first. */
const ask = (path, options = {}) =>
  new Promise((resolve, reject) => {
    const call = request({ host, path, rejectUnauthorized: false, ...options }, (response) => {
      let body = '';
      response.on('data', (chunk) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    call.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode, headers: response.headers, body: '' });
    });
    call.on('error', reject).end(options.body);
  });

const logIn = async (page, email, password) => {
  await page.goto(HOME);
  await button(page, 'Sign in').click();
  await page.waitForURL(`${WEB_URL}/dex/**`);
  await page.locator('input[name=login]').fill(email);
  await page.locator('input[name=password]').fill(password);
  await page.locator('button[type=submit]').click();
};

const steps = {
  /** What must not be reachable, and what must. */
  async outside() {
    const authorization = `Bearer ${METRICS_TOKEN}`;
    for (const path of [
      '/metrics',
      '/metrics/',
      '//metrics',
      '/%6detrics',
      '/api/metrics',
      '/api/../metrics',
      '/api/%2e%2e/metrics',
      '/auth/../metrics',
      '/gateway/metrics',
      '/gateway/mcp/v1/sessions/../../../metrics',
      '/gateway/internal/v1/connector-refreshes',
      '/gateway/healthz',
      '/internal/ports/certificate',
      '/api/../internal/ports/certificate',
    ]) {
      for (const headers of [{}, { authorization }, { authorization, 'x-forwarded-for': '127.0.0.1' }]) {
        const { status, body } = await ask(path, { headers });
        assert.ok(status === 404 || status === 400, `${path} answered ${status}`);
        assert.doesNotMatch(body, /# (HELP|TYPE)|process_cpu/, path);
      }
    }
    done('no metrics and no internal routes of the gateway, also with the right token');

    const redirect = await new Promise((resolve, reject) => {
      plainGet(`http://${host}/o/x`, resolve).on('error', reject);
    });
    assert.equal(redirect.statusCode, 308);
    assert.equal(redirect.headers.location, `${WEB_URL}/o/x`);
    const app = await ask('/');
    assert.equal(app.status, 200);
    assert.match(app.headers['strict-transport-security'], /max-age/);
    // Services that make previews of links need the whole address of the picture.
    const [, banner] = /property="og:image" content="([^"]*)"/.exec(app.body);
    assert.equal(banner, `${WEB_URL}/social-banner.png`);
    const picture = await ask('/social-banner.png');
    assert.deepEqual([picture.status, picture.headers['content-type']], [200, 'image/png']);
    assert.equal((await ask('/api/readyz')).status, 200);
    assert.equal((await ask('/api/v1/me')).status, 401);
    assert.equal((await ask('/hooks/x')).status, 404);
    assert.equal((await ask('/mcp/v1/manage', { method: 'POST' })).status, 401);
    const discovery = JSON.parse((await ask('/dex/.well-known/openid-configuration')).body);
    assert.equal(discovery.issuer, `${WEB_URL}/dex`);
    const session = '00000000-0000-7000-8000-000000000001';
    const agent = await ask(`/gateway/mcp/v1/sessions/${session}?token=${'x'.repeat(30)}`, {
      method: 'POST',
    });
    assert.equal(agent.status, 401);
    assert.match(agent.body, /unknown or expired token/);
    const upgrade = {
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      authorization: `Bearer ${'x'.repeat(30)}`,
    };
    // The upgrade gets through. The api judges the token afterwards, over the socket.
    assert.equal((await ask('/runtime/v1/connect', { headers: upgrade })).status, 101);
    done('plain HTTP leads to HTTPS, and every service is behind its path');

    // Nobody has a certificate made for a name that is no page.
    const servername = `3000-${'a'.repeat(16)}.${PORTS_HOST}`;
    await assert.rejects(ask('/', { servername, headers: { host: servername } }), /alert|EPROTO|reset/i);
    const greeting = await new Promise((resolve, reject) => {
      const socket = connect(2222, 'api');
      socket.once('data', (data) => {
        socket.destroy();
        resolve(data.toString());
      });
      socket.once('error', reject);
    });
    assert.match(greeting, /^SSH-2\.0-/);
    done('no certificate for unknown names, and SSH answers');
  },

  /** The password of the development users, and then the one that was generated. */
  async 'sign-in'(browser) {
    const password = readFileSync(0, 'utf8').trim();
    for (const email of [ADMIN_EMAIL, 'admin@example.test', 'member@example.test']) {
      const page = await open(browser, 'stranger');
      await logIn(page, email, 'password');
      await page.getByText(/Invalid Email Address and password/i).waitFor();
      await page.context().close();
    }
    problems.length = 0; // The browser reports the refusals.
    done('the passwords of the development users do not work');

    const page = await open(browser, 'admin');
    await page.goto(HOME);
    await button(page, 'Sign in').click();
    await page.waitForURL(`${WEB_URL}/dex/**`);
    assert.ok(await page.locator('.theme-navbar__logo').evaluate((logo) => logo.naturalWidth > 0));
    // The templates of Dex number the fields of the form.
    await look(page, 'hosted-dex', '.theme-panel', ['tabindex']);
    await logIn(page, ADMIN_EMAIL, password);
    await page.waitForURL(HOME);
    await page.getByRole('heading', { level: 1, name: 'All sessions' }).waitFor();
    const { organizations } = await page.evaluate(async () => (await fetch('/api/v1/me')).json());
    assert.deepEqual(
      organizations.map(({ slug, role }) => [slug, role]),
      [[ORGANIZATION, 'owner']],
    );
    const cookie = (await page.context().cookies()).find(({ name }) => name === 'yoke_session');
    assert.ok(cookie.httpOnly && cookie.secure, 'the session cookie is not protected');
    await page.context().storageState({ path: STATE });
    await look(page, 'hosted-signed-in');
    done('signed in with the generated password, as the owner of the only organization');
  },

  /** With the cookie of before a restart. */
  async 'signed-in'(browser) {
    const page = await open(browser, 'admin', { storageState: STATE });
    await page.goto(HOME);
    await page.getByRole('heading', { level: 1, name: 'All sessions' }).waitFor();
    if (process.argv[3]) await content(page).getByRole('link', { name: process.argv[3] }).waitFor();
    done('still signed in');
  },

  /**
   * A new chat with a real harness, by typing and Enter: `node hosted.mjs new-chat <account>`. Billable.
   * Only the account is chosen, so that nobody else's login is used. It ends the session.
   */
  async 'new-chat'(browser) {
    const page = await open(browser, 'admin', { storageState: STATE });
    const message = 'Run `date > here.txt` in your shell, then reply "all done" only.';
    await startSession(page, message, {
      org: ORGANIZATION,
      picture: 'hosted-new-chat',
      prepare: async () => {
        await button(page, /^Agent:/).click();
        await page.getByRole('menuitem', { name: /^Account/ }).click();
        await page.getByRole('menuitemradio', { name: process.argv[3] }).click();
        await button(page, 'Permission mode: Auto').waitFor();
      },
    });
    const path = `/api/v1/orgs/${ORGANIZATION}/sessions/${page.url().split('/').at(-1)}`;
    const read = () => page.evaluate(async (address) => (await fetch(address)).json(), path);
    try {
      await log(page).getByText('all done', { exact: true }).waitFor({ timeout: 300_000 });
      await button(page, 'Permission mode: Auto').waitFor();
      const { id, provider, machine } = await read();
      done(`session ${id} on ${provider.name} (${provider.kind}), its machine is ${machine.status}`);
      assert.equal(await page.getByRole('button', { name: 'Allow', exact: true }).count(), 0);
      await look(page, 'hosted-new-chat-answer');
      done(`the conversation: ${await shown(page)}`);
      await page.goto(`${WEB_URL}/o/${ORGANIZATION}/settings/usage`);
      await page.getByRole('heading', { level: 1 }).waitFor();
      await look(page, 'hosted-usage');
    } finally {
      const status = await page.evaluate(async (address) => {
        const { csrfToken } = await (await fetch('/api/v1/me')).json();
        const headers = { 'x-csrf-token': csrfToken, 'idempotency-key': globalThis.crypto.randomUUID() };
        return (await fetch(`${address}/end`, { method: 'POST', headers })).status;
      }, path);
      done(`ending the session answered ${status}`);
      for (let tries = 0; (await read()).machine?.status !== 'destroyed'; tries++) {
        assert.ok(tries < 120, 'the machine may still exist');
        await page.waitForTimeout(1_000);
      }
      done('its machine is destroyed');
    }
  },

  /** A session that has ended, by its title, as somebody finds it later: `node hosted.mjs finished <title>`. */
  async finished(browser) {
    const page = await open(browser, 'admin', { storageState: STATE });
    await page.goto(HOME);
    await page.getByRole('heading', { level: 1, name: 'All sessions' }).waitFor();
    await button(page, 'Archived').click();
    await content(page).getByRole('link', { name: process.argv[3] }).first().waitFor();
    await look(page, 'hosted-sessions');
    await content(page).getByRole('link', { name: process.argv[3] }).first().click();
    await log(page).getByText('result.txt').first().waitFor();
    await look(page, 'hosted-finished');
    done(`${process.argv[3]} can be read after its end`);
  },

  /** A session of the fake harness on the local provider, and a terminal. */
  async session(browser) {
    const page = await open(browser, 'admin', { storageState: STATE });
    await page.goto(HOME);
    await page.getByRole('heading', { level: 1, name: 'All sessions' }).waitFor();
    await page.evaluate(async (organization) => {
      const { csrfToken } = await (await fetch('/api/v1/me')).json();
      const post = async (path, body) => {
        const response = await fetch(`/api/v1/orgs/${organization}/provider-profiles${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken },
          ...(body && { body: JSON.stringify(body) }),
        });
        if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
        return response.json();
      };
      const { id } = await post('', { kind: 'local', name: 'local', config: {} });
      await post(`/${id}/validate`);
      await post(`/${id}/enable`);
    }, ORGANIZATION);
    await page.reload();

    await startSession(page, 'Hello through the proxy', { org: ORGANIZATION, title: 'Hosted' });
    await log(page).getByText('Echo: Hello through the proxy').waitFor({ timeout: START });
    await button(page, 'Send').waitFor();
    await send(page, '/slow 8');
    const since = performance.now();
    await log(page).getByText('tick-3').waitFor();
    const first = performance.now() - since;
    await button(page, 'Stop').waitFor();
    assert.ok(first < 5_000, `the first words took ${first} ms`);
    await button(page, 'Send').waitFor();
    done(`an answer is streamed, its first words after ${Math.round(first)} ms of 8 s`);

    await button(page, 'Terminal').click();
    const terminal = page.getByRole('region', { name: 'Terminal' });
    await terminal.getByText('Connected', { exact: true }).waitFor({ timeout: START });
    const printed = await readTerminal(page);
    await page.keyboard.type('echo "a real shell $((40 + 2))"');
    await page.keyboard.press('Enter');
    await printed.getByText('a real shell 42').waitFor();
    await look(page, 'hosted-terminal');
    done('a terminal works');

    // A server on the machine is found, announced, and opened with one click, at a name of its own.
    await page.keyboard.type(
      `node -e "require('http').createServer((q, s) => s.end('served at ' + q.url)).listen(4173)" &`,
    );
    await page.keyboard.press('Enter');
    await log(page)
      .getByText(/listens on port 4173/)
      .waitFor({ timeout: START });
    const [preview] = await Promise.all([
      page.waitForEvent('popup'),
      log(page).getByRole('button', { name: 'Open port 4173' }).click(),
    ]);
    await preview.getByText('served at /').waitFor({ timeout: START });
    const address = new URL(preview.url());
    assert.ok(address.host.startsWith('4173-') && address.host.endsWith(`.${PORTS_HOST}`), address.host);
    assert.equal(address.protocol, 'https:');
    const { hostname: servername } = address;
    const stranger = await ask('/', { servername, headers: { host: servername } });
    assert.equal(stranger.status, 401);
    done('a port is found, opened through the proxy with a certificate of its own, and refused to strangers');
  },
};

const step = process.argv[2];
const browser = await chromium.launch({
  args: [
    '--ignore-certificate-errors',
    // The network of the test has no names with a `*`.
    ...(PORTS_HOST ? [`--host-resolver-rules=MAP *.${PORTS_HOST} ${host}`] : []),
  ],
});
try {
  await steps[step](browser);
} catch (error) {
  problems.push(error.stack);
  for (const [index, page] of browser
    .contexts()
    .flatMap((context) => context.pages())
    .entries()) {
    await page.screenshot({ path: `/tmp/walk-through/failed-${index}.png` }).catch(() => undefined);
  }
}
await browser.close();
for (const problem of problems) console.error(problem);
process.exitCode = problems.length === 0 ? 0 : 1;
