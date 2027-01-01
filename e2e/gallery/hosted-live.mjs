// What people see of a session with a real harness on an installation on the internet, in a real browser:
// `HOSTED_CHECK=experience e2e/hosted-live.sh daytona <harness>`. Billable, with short prompts.
//
// The person who signs in may use the installation for real. So this only touches sessions, a connector and
// a setting that it made itself, never opens another session, and puts back what it changed.
//
// `HOSTED_STEPS` chooses other steps, which are in hosted-work.mjs: what runs, how it is written and typed.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import sharp from 'sharp';
import {
  button,
  chooseMode,
  content,
  done,
  log,
  look,
  open,
  problems,
  rename,
  send,
  WEB_URL,
} from './real-browser.mjs';
import { steps } from './hosted-work.mjs';
import { closePanel, openRow, openTab, sessionPanel } from './session-panel.mjs';

const {
  HOSTED_USER,
  HOSTED_ORG = 'main',
  HOSTED_HARNESS = 'claude-code',
  HOSTED_PROFILE,
  HOSTED_ACCOUNT,
  HOSTED_CONNECTOR_URL,
  HOSTED_STEPS,
} = process.env;
const HARNESSES = {
  'claude-code': { label: 'Claude Code', model: 'Haiku 5.5', id: 'haiku', reported: /haiku/ },
  codex: { label: 'Codex', model: 'GPT-6-Luna', id: 'gpt-6-luna', reported: /gpt-6-luna/ },
  antigravity: {
    ...{ label: 'Antigravity', model: 'Gemini Hydrogen', id: 'gemini-4-hydrogen' },
    reported: /^gemini-4-hydrogen/,
  },
};
const harness = HARNESSES[HOSTED_HARNESS];
const isFirst = HOSTED_HARNESS === 'claude-code';
/** Public, with nothing but one line in the file README. Nothing here can sign in to GitHub. */
const REPOSITORY = 'octocat/Hello-World';
/** For one turn, with a new machine and its installation before it. */
const TURN = 420_000;
const tag = String(randomInt(1_000, 9_999));
const TITLE = `batch3 ${HOSTED_HARNESS} ${tag}`;
const RENAMED = `batch3 renamed ${tag}`;
let title = TITLE;
const picture = (name) => `experience-${HOSTED_HARNESS}-${name}`;

const browser = await chromium.launch();
let page;
let sessionId;
const undo = [];
const failed = [];

/** One line of the report. The others still run when one fails, because each session costs turns. */
async function check(name, work) {
  try {
    await work();
    done(name);
  } catch (error) {
    failed.push(name);
    problems.push(`${name}: ${error.stack}`);
    await page
      .screenshot({ path: `/tmp/walk-through/${picture(`failed-${failed.length}`)}.png` })
      .catch(() => {});
    console.error(`FAILED: ${name}: ${error.message}`);
    await page.keyboard.press('Escape').catch(() => {});
  }
}

const api = (method, path, body, on = page) =>
  on.evaluate(
    async ([method, path, body]) => {
      const { csrfToken } = await (await fetch('/api/v1/me')).json();
      const response = await fetch(path, {
        method,
        headers: {
          ...(body && { 'content-type': 'application/json' }),
          'x-csrf-token': csrfToken,
          'idempotency-key': globalThis.crypto.randomUUID(),
        },
        ...(body && { body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
      return response.status === 204 ? null : response.json();
    },
    [method, `/api/v1/orgs/${HOSTED_ORG}${path}`, body],
  );
const session = () => api('GET', `/sessions/${sessionId}`);
async function eventually(what, limit, ask) {
  for (const end = Date.now() + limit; ;) {
    const answer = await ask();
    if (answer) return answer;
    if (Date.now() > end) throw new Error(`waited ${limit / 1000} s in vain for ${what}`);
    await page.waitForTimeout(1_000);
  }
}
const inShort = ({ id, title, status, machine, pinned }) => ({
  ...{ id, title, status, pinned },
  machine: machine?.status ?? null,
});
const listed = async () => (await api('GET', '/sessions?limit=100')).items.map(inShort);

/** A picture with one word and one shape, both by chance, so that nobody can guess what is on it. */
async function drawing(format) {
  const any = (values) => values[randomInt(values.length)];
  const word = `${any(['HERON', 'MAPLE', 'COBALT', 'TUNDRA', 'WALNUT'])} ${randomInt(100, 999)}`;
  const [colour, fill] = any([
    ['red', '#dc2626'],
    ['green', '#16a34a'],
    ['blue', '#2563eb'],
  ]);
  const [shape, drawn] = any([
    ['triangle', '<path d="M90 60 160 200H20Z"/>'],
    ['circle', '<circle cx="90" cy="130" r="70"/>'],
    ['square', '<rect x="20" y="60" width="140" height="140"/>'],
  ]);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="260"><rect width="640" height="260" fill="#fff"/>` +
    `<g fill="${fill}">${drawn}</g><text x="190" y="155" font-family="Inter" font-size="72" font-weight="700">${word}</text></svg>`;
  const buffer = await sharp(Buffer.from(svg)).toFormat(format).toBuffer();
  return {
    file: { name: `picture.${format}`, mimeType: `image/${format}`, buffer },
    // On one line, so that the parts of several pictures cannot be mixed up.
    isIn: (answer) =>
      answer
        .toUpperCase()
        .split('\n')
        .some((line) => [word, colour, shape].every((part) => line.includes(part.toUpperCase()))),
    says: `${word}, ${colour} ${shape}`,
  };
}
const LOOK =
  'Look at what is attached, without any tools. Reply with one line for each picture and nothing else: the ' +
  'word and number that are written on it, then the colour and the name of the shape.';

/** Waits for the end of the newest turn, and tells what the product has written down about it. */
async function turn(what) {
  const messages = async () => (await api('GET', `/sessions/${sessionId}/messages?limit=100`)).items;
  const { turnId } = (await messages()).findLast(({ role }) => role === 'user');
  const ended = await eventually(`the end of the turn (${what})`, TURN, async () => {
    const view = await api('GET', `/sessions/${sessionId}/turns/${turnId}`);
    return /^(completed|failed|interrupted)$/.test(view.status) && view;
  });
  const answer = (await messages())
    .filter((message) => message.turnId === turnId && message.role === 'assistant')
    .map(({ body }) => body)
    .join('\n');
  const { items } = await api('GET', `/sessions/${sessionId}/timeline?limit=200`);
  const events = items.map(({ event }) => event).filter((event) => event.turnId === turnId);
  const started = events.find(({ type }) => type === 'turn.started');
  const tools = events.filter(({ type }) => type === 'tool.requested').length;
  console.error(
    `  turn ${what}: ${ended.status}, model ${ended.model} (reported ${ended.reportedModel}), effort ` +
      `${ended.reasoningEffort}, in the journal ${started?.model}/${started?.reasoningEffort}, mode ` +
      `${ended.permissionMode}, ${tools} tools: ${JSON.stringify(answer.slice(0, 200))}`,
  );
  assert.equal(ended.status, 'completed');
  return { ...ended, answer, started, tools };
}
/** Without a tool, only the model itself can have looked. */
const saw = ({ answer, tools }, drawings) => {
  for (const { isIn, says } of drawings) assert.ok(isIn(answer), `not ${says}: ${answer}`);
  assert.equal(tools, 0);
};
const carries = ({ model, reasoningEffort, reportedModel, started }, effort) => {
  assert.deepEqual([model, reasoningEffort], [harness.id, effort]);
  assert.deepEqual([started?.model, started?.reasoningEffort], [harness.id, effort]);
  assert.match(reportedModel ?? '', harness.reported);
};

const sidebar = () => page.getByRole('navigation', { name: 'Main' });
const row = () =>
  sidebar()
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: title, exact: true }) });
const group = (name) => sidebar().getByRole('list', { name, exact: true });
const act = async (name) => {
  await row().hover();
  await button(page, `More options for ${title}`).click();
  await page.getByRole('menuitem', { name }).click();
};
const attached = () => page.getByRole('list', { name: 'Attached images' });
const uploaded = async (name) => {
  await button(page, `Remove ${name}`).waitFor();
  await page.getByText(`Uploading ${name}`).waitFor({ state: 'detached', timeout: 60_000 });
};

async function signIn() {
  const password = readFileSync(0, 'utf8').trim();
  page = await open(browser, 'person');
  await page.goto(`${WEB_URL}/o/${HOSTED_ORG}/settings`);
  await button(page, 'Sign in').waitFor();
  if (isFirst && !HOSTED_STEPS)
    await check('the sign-in page has the logo, the icons and a picture for previews', brand);
  await button(page, 'Sign in').click();
  await page.waitForURL(`${WEB_URL}/dex/**`);
  // With more than one way to sign in, Dex asks for the way first.
  const [form, way] = [page.locator('input[name=login]'), page.getByText('Log in with Email')];
  await form.or(way).first().waitFor();
  if (await way.isVisible()) await way.click();
  await form.waitFor();
  if (isFirst && !HOSTED_STEPS) {
    await check('the form of Dex has the logo', async () => {
      assert.ok(await page.locator('.theme-navbar__logo').evaluate((logo) => logo.naturalWidth > 0));
      await look(page, picture('dex'), '.theme-panel', ['tabindex']);
    });
  }
  await page.locator('input[name=login]').fill(HOSTED_USER);
  await page.locator('input[name=password]').fill(password);
  await page.locator('button[type=submit]').click();
  await page.waitForURL(`${WEB_URL}/o/${HOSTED_ORG}/settings`);
}

async function brand() {
  await page
    .getByRole('img', { name: /Yoke Plane/ })
    .first()
    .waitFor();
  await look(page, picture('sign-in'));
  const pictures = await page.evaluate(async () => {
    const of = (selector, name) =>
      [...globalThis.document.head.querySelectorAll(selector)].map((element) => element.getAttribute(name));
    const manifest = await (await fetch('/manifest.json')).json();
    const addresses = [
      ...of('link[rel=icon], link[rel=apple-touch-icon]', 'href'),
      ...of('meta[property="og:image"]', 'content'),
      ...manifest.icons.map(({ src }) => src),
    ];
    return Promise.all(
      addresses.map(async (address) => {
        const response = await fetch(address);
        const blob = await response.blob();
        const image = new globalThis.Image();
        image.src = globalThis.URL.createObjectURL(blob);
        await image.decode();
        return [address, response.status, blob.type, image.naturalWidth, image.naturalHeight];
      }),
    );
  });
  console.error(`  ${pictures.map((one) => one.join(' ')).join('\n  ')}`);
  assert.ok(pictures.length >= 5);
  for (const [address, status, type] of pictures) assert.ok(status === 200 && /^image\//.test(type), address);
  const banner = pictures.find(([address]) => address.endsWith('/social-banner.png'));
  assert.equal(banner?.[0], `${WEB_URL}/social-banner.png`);
  assert.deepEqual(banner?.slice(3), [1200, 600]);
}

/** Files that no message may carry, refused in the page and by the server. Nothing is sent. */
async function refusals() {
  const files = page.getByLabel('Images to attach');
  const alert = page.getByRole('alert');
  const large = randomBytes(6 * 1024 * 1024);
  await files.setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: large });
  await alert.getByText('large.png has 6 MB. An image can have up to 5 MB.').waitFor();
  await look(page, picture('too-large'));
  await files.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await alert.getByText('notes.txt is not a PNG, JPEG, WebP or GIF image.').waitFor();
  assert.equal(await attached().count(), 0);

  // It calls itself a picture, so only the server can tell.
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
  await files.setInputFiles({ name: 'false.png', mimeType: 'image/png', buffer: svg });
  const said = alert.getByText(/^false\.png was not uploaded\./);
  await said.waitFor();
  console.error(`  the server: ${await said.innerText()}`);
  await look(page, picture('wrong-type'));
  await button(page, 'Remove false.png').click();
  await attached().waitFor({ state: 'detached' });

  const answer = await page.evaluate(async (path) => {
    const { csrfToken } = await (await fetch('/api/v1/me')).json();
    const body = new Uint8Array(6 * 1024 * 1024);
    body.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const response = await fetch(path, { method: 'POST', headers: { 'x-csrf-token': csrfToken }, body });
    return [response.status, (await response.json()).error.code];
  }, `/api/v1/orgs/${HOSTED_ORG}/attachments?name=large.png`);
  assert.deepEqual(answer, [413, 'image_too_large']);
  // The browser reports the two refusals of the server.
  const reported = problems.splice(0);
  const others = reported.filter((problem) => !/status of (413|415)/.test(problem));
  problems.push(...others);

  // Nearly as large as it may be, through the proxy of the installation.
  const noise = await sharp(randomBytes(1_250 * 1_250 * 3), {
    raw: { width: 1_250, height: 1_250, channels: 3 },
  })
    .png()
    .toBuffer();
  assert.ok(noise.length > 4.4 * 1024 * 1024 && noise.length < 5 * 1024 * 1024, String(noise.length));
  await files.setInputFiles({ name: 'noise.png', mimeType: 'image/png', buffer: noise });
  await uploaded('noise.png');
  assert.equal(await alert.count(), 0);
  await button(page, 'Remove noise.png').click();
  await attached().waitFor({ state: 'detached' });
}

/** The harness, the account, the model with little effort, and where it runs, on the page for a new chat. */
async function chooseAll(profile) {
  await sidebar().getByRole('link', { name: 'New chat' }).click();
  await button(page, /^Agent:/).waitFor();
  await button(page, /^Agent:/).click();
  await page
    .getByRole('group', { name: 'Harness' })
    .getByRole('menuitemradio', { name: harness.label })
    .click();
  // There is nothing to choose for somebody with one account only.
  await page.getByRole('menuitem', { name: /^Effort/ }).waitFor();
  const accounts = page.getByRole('menuitem', { name: /^Account/ });
  if ((await accounts.count()) > 0) {
    await accounts.click();
    // One name can be the beginning of another.
    const named = page.getByRole('menuitemradio').filter({ hasText: HOSTED_ACCOUNT });
    await named.filter({ has: page.getByText(HOSTED_ACCOUNT, { exact: true }) }).click();
    await button(page, /^Agent:/).click();
  }
  const model = page.getByRole('menuitemradio', { name: new RegExp(`^${harness.model}`) });
  if ((await model.count()) === 0) await page.getByRole('menuitem', { name: 'More models' }).click();
  await model.click();
  await button(page, /^Agent:/).click();
  await page.getByRole('menuitem', { name: /^Effort/ }).click();
  await page.getByRole('menuitemradio', { name: /^Low/ }).waitFor();
  await look(page, picture('effort-menu'), '[role=menu]');
  await page.getByRole('menuitemradio', { name: /^Low/ }).click();
  await button(page, `Agent: ${harness.label}, model ${harness.model}, effort low`).waitFor();

  await button(page, /^Compute provider:/).click();
  await page.getByRole('dialog', { name: 'Compute provider' }).getByText(profile.name).click();
}

/** Everything about a new session is chosen on its page, as a person does it. */
async function chooseConnector(connector) {
  await button(page, /^Connectors:/).click();
  await page.getByRole('checkbox', { name: connector.displayName, exact: true }).click();
  await page.keyboard.press('Escape');
  await button(page, 'Connectors: 1 connector').waitFor();
}

/** A small public one, which is only read. */
async function chooseRepository(name = REPOSITORY) {
  // With one chosen there is another button for the next.
  await button(page, 'Repository: Add repository').or(button(page, 'Repository: No repository')).click();
  const picker = page.getByRole('dialog', { name: 'Add a repository' });
  const search = picker.getByRole('combobox', { name: 'Search repositories' });
  await search.fill(`https://github.com/${name}`);
  await picker.getByRole('option', { name: new RegExp(`^${name}`) }).click();
  await button(picker, 'Add').click();
  await button(page, `Repository: ${name}`).waitFor();
}

async function newChat(connector, profile, drawn) {
  await chooseAll(profile);
  await chooseRepository();
  if (connector) await chooseConnector(connector);

  await page.getByLabel('Images to attach').setInputFiles(drawn.file);
  await uploaded(drawn.file.name);
  const input = page.getByRole('textbox', { name: 'Message' });
  await input.fill(LOOK);
  await look(page, picture('new-chat'));
  await input.press('Enter');
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  sessionId = page.url().split('/').at(-1);
  await rename(page, TITLE);
  console.error(`  session ${sessionId}`);
}

/** The sent picture: small, then large, then once more from the server. */
async function seen(name) {
  const enlarge = log(page).getByRole('button', { name: `Enlarge ${name}` });
  const isLoaded = (selector) =>
    page.waitForFunction((selector) => {
      const image = globalThis.document.querySelector(selector);
      return image?.complete && image.naturalWidth === 640;
    }, selector);
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await enlarge.waitFor();
    await isLoaded(`[role=log] button[aria-label="Enlarge ${name}"] img`);
    await enlarge.click();
    await page.getByRole('dialog', { name }).waitFor();
    await isLoaded('[role=dialog] img');
    if (reload) await look(page, picture(`large-${name.split('.')[1]}`));
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name }).waitFor({ state: 'detached' });
  }
}

/** Gives the page pictures as the clipboard or the mouse does. */
const hand = (drawings, how) =>
  page.evaluate(
    ([files, how]) => {
      const { document, DataTransfer, File, ClipboardEvent, DragEvent, atob } = globalThis;
      const transfer = new DataTransfer();
      for (const [name, type, data] of files) {
        transfer.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, { type }));
      }
      const options = { bubbles: true, cancelable: true };
      if (how === 'paste') {
        const input = document.querySelector('textarea');
        input.dispatchEvent(new ClipboardEvent('paste', { ...options, clipboardData: transfer }));
      } else document.body.dispatchEvent(new DragEvent('drop', { ...options, dataTransfer: transfer }));
    },
    [drawings.map(({ file }) => [file.name, file.mimeType, file.buffer.toString('base64')]), how],
  );

async function chooseEffort(name) {
  await button(page, /^Model:/).click();
  await page.getByRole('menuitem', { name: /^Effort/ }).click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
  await button(page, `Model: ${harness.model}, effort ${name.toLowerCase()}`).waitFor();
}

/** The column beside the chat against what the api says. */
async function sections(connector, profile) {
  const { items: projects } = await api('GET', '/projects');
  const now = await session();
  const overview = await openTab(page, 'Overview');
  for (const text of [harness.label, REPOSITORY, now.repository.branch]) {
    await overview.getByText(text, { exact: true }).waitFor();
  }
  const details = await openRow(page, 'Details');
  for (const text of [`Daytona: ${profile.name}`, projects.find(({ id }) => id === now.projectId).name]) {
    await details.getByText(text, { exact: true }).waitFor();
  }
  assert.equal(now.machine.status, 'running');
  await details.getByText(/^Pauses in/).waitFor();
  await details.getByText('Pauses when idle for', { exact: true }).waitFor();

  const { total } = await api('GET', `/sessions/${sessionId}/usage`);
  const usage = await openRow(page, 'Usage');
  const count = new Intl.NumberFormat('en');
  await usage.getByText(count.format(total.outputTokens), { exact: true }).first().waitFor();
  const tokensIn = total.inputTokens + total.cacheReadTokens + total.cacheWriteTokens;
  await usage.getByText(count.format(tokensIn), { exact: true }).first().waitFor();
  const { items: accounts } = await api('GET', '/harness-accounts');
  assert.equal(accounts.find(({ label }) => label === HOSTED_ACCOUNT).id, now.harnessAccountId);

  if (connector) {
    const connectors = await openRow(page, 'Connectors');
    const box = (checked) =>
      connectors.getByRole('checkbox', { name: connector.displayName, exact: true, checked });
    const granted = async () =>
      (await api('GET', `/sessions/${sessionId}/connectors`)).items.map(({ id }) => id);
    await box(true).waitFor();
    assert.deepEqual(await granted(), [connector.id]);
    await box(true).click();
    await box(false).waitFor();
    await eventually('the connector to be taken away', 10_000, async () => (await granted()).length === 0);
    await box(false).click();
    await box(true).waitFor();
    await eventually('the connector to be back', 10_000, async () => (await granted()).length === 1);
  }
  await look(page, picture('details'));
  await closePanel(page);
  await openTab(page, 'Overview');
}

const changed = () => page.getByRole('tabpanel', { name: 'Changes', exact: true });
const file = (name) =>
  changed().getByRole('list', { name: 'Files that differ' }).getByRole('button', { name });

async function changes() {
  await openTab(page, 'Changes');
  await file(/README/).waitFor({ timeout: 30_000 });
  await file(/today\.md/).waitFor();
  await changed()
    .getByText(/2 files not committed/i)
    .waitFor();
  await look(page, picture('changes'));
  for (const [name, words] of [
    [/README/, `heron ${tag}`],
    [/today\.md/, 'Written by the agent'],
  ]) {
    // Those of a few files are open already.
    if ((await file(name).first().getAttribute('aria-expanded')) === 'false')
      await file(name).first().click();
    await changed().getByRole('group', { name }).getByText(words).first().waitFor({ timeout: 30_000 });
    await look(page, picture(`diff-${words.split(' ')[0].toLowerCase()}`));
  }
}

/** The marks that the sidebar has for a session while the person is on another page. */
async function marks() {
  await sidebar().getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
  await row().getByTitle('Waits for approval').waitFor({ timeout: 120_000 });
  await look(page, picture('waiting'));
  await row().getByRole('link').click();
  // The harness may ask for each command.
  await eventually('the last question', 120_000, async () => {
    const allow = button(page, 'Allow').first();
    if (await allow.isVisible()) await allow.click();
    const { items } = await api('GET', `/sessions/${sessionId}/approvals`);
    return items.length === 0;
  });
}

async function committed() {
  await openTab(page, 'Changes');
  await changed()
    .getByText(/1 commit ahead of/i)
    .waitFor({ timeout: 30_000 });
  await changed()
    .getByText(/1 file not committed/i)
    .waitFor();
  await changed()
    .getByText(/1 not pushed/i)
    .waitFor();
  await look(page, picture('committed'));
  // There is no name for commits here, and the product says so. Push is not touched by anything.
  await button(changed(), 'Commit').click();
  const dialog = page.getByRole('dialog', { name: 'Commit all changes' });
  await button(dialog, 'Commit').click();
  await dialog
    .getByRole('alert')
    .or(changed().getByText(/2 commits ahead of/i))
    .first()
    .waitFor({ timeout: 30_000 });
  await look(page, picture('commit-dialog'));
  const says = (await dialog.count()) ? await dialog.getByRole('alert').innerText() : 'committed';
  console.error(`  the button Commit: ${JSON.stringify(says)}`);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
}

async function navigation() {
  await group('Today').getByRole('link', { name: title, exact: true }).waitFor();
  await act('Pin');
  await group('Pinned').getByRole('link', { name: title, exact: true }).waitFor();
  await page.reload();
  await group('Pinned').getByRole('link', { name: title, exact: true }).waitFor();
  await look(page, picture('pinned'));
  await act('Unpin');
  await group('Today').getByRole('link', { name: title, exact: true }).waitFor();
  assert.equal((await listed()).find(({ id }) => id === sessionId).pinned, false);

  await button(page, 'Group sessions').click();
  await page.getByRole('menuitemradio', { name: 'Project' }).click();
  const { projectId } = await session();
  const { items } = await api('GET', '/projects');
  const { name } = items.find(({ id }) => id === projectId);
  await group(name).getByRole('link', { name: title, exact: true }).waitFor();
  await look(page, picture('by-project'));
  await button(page, 'Group sessions').click();
  await page.getByRole('menuitemradio', { name: 'Day' }).click();
  await group('Today').waitFor();

  await act('Rename…');
  const dialog = page.getByRole('dialog', { name: 'Rename session' });
  await dialog.getByRole('textbox', { name: 'Title' }).fill(RENAMED);
  await button(dialog, 'Save').click();
  title = RENAMED;
  await row().waitFor();
  await page.getByRole('heading', { level: 1, name: RENAMED }).waitFor();
  assert.equal((await session()).title, RENAMED);

  await sidebar().getByRole('link', { name: 'Settings', exact: true }).click();
  await page.keyboard.press('Control+K');
  await page.getByRole('combobox', { name: 'Search' }).fill(RENAMED.toUpperCase());
  await page.getByRole('option', { name: new RegExp(`^${RENAMED}`) }).waitFor();
  await page.waitForTimeout(500);
  await look(page, picture('search'));
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { level: 1, name: RENAMED }).waitFor();

  await sidebar().getByRole('link', { name: 'All sessions' }).click();
  await content(page).getByRole('list', { name: 'Sessions' }).getByRole('link', { name: RENAMED }).waitFor();
  await look(page, picture('all-sessions'));
  await row().getByRole('link').click();
  await log(page).waitFor();

  await page.keyboard.press('Control+B');
  await button(page, 'Expand sidebar').waitFor();
  assert.equal(await row().count(), 0);
  await look(page, picture('rail'));
  await button(page, 'Expand sidebar').click();
  await row().waitFor();
}

/** The same session on a phone, with the sidebar as a drawer. */
async function phone() {
  const storageState = await page.context().storageState();
  const small = await open(browser, 'phone', { storageState, viewport: { width: 390, height: 844 } });
  try {
    await small.goto(page.url());
    await log(small).waitFor();
    await look(small, picture('phone-chat'));
    await button(small, 'Open navigation').click();
    await small.getByRole('link', { name: title, exact: true }).waitFor();
    await look(small, picture('phone-drawer'));
    await small.keyboard.press('Escape');
    await (await openTab(small, 'Overview')).getByText(harness.label, { exact: true }).waitFor();
    await look(small, picture('phone-details'));
    await small.keyboard.press('Escape');
    await sessionPanel(small).waitFor({ state: 'detached' });
    await button(small, /^Model:/).click();
    await small.getByRole('menuitem', { name: /^Effort/ }).click();
    await small.getByRole('menuitemradio', { name: /^Low/ }).waitFor();
    await look(small, picture('phone-effort'), '[role=menu]');
  } finally {
    await small.context().close();
  }
}

/** Only turns with an API key count, and there is no key: a tiny budget must stop nothing here. */
async function budget() {
  const { projectId } = await session();
  const key = 'budget.monthlyCostMicrosPerProject';
  const { settings } = await api('GET', `/settings?projectId=${projectId}`);
  const before = settings.find((setting) => setting.key === key);
  assert.ok(before, 'the setting is not in the view of the project');
  assert.equal(JSON.stringify(before).includes(`"scope":"project"`), false, 'somebody set a budget here');
  const change = (entry) =>
    api('PUT', '/settings', { scope: 'project', scopeId: projectId, changes: [{ key, ...entry }] });
  undo.push(['the budget of the project', () => change({ clear: true })]);
  await change({ value: 10_000 });
  await page.goto(`${WEB_URL}/o/${HOSTED_ORG}/settings/usage?view=cost`);
  const { items: projects } = await api('GET', '/projects');
  const { name } = projects.find(({ id }) => id === projectId);
  await page.getByRole('meter', { name }).waitFor();
  await page.getByText('$0.00 of $0.01').waitFor();
  await look(page, picture('budget'));
}

/** Ends a session that was made here, and waits until its machine is gone. */
async function end(id) {
  // Also when it is archived, which leaves the machine to its clocks.
  await api('POST', `/sessions/${id}/end`);
  await eventually('the machine to be destroyed', 280_000, async () => {
    const { machine } = await api('GET', `/sessions/${id}`);
    return !machine || machine.status === 'destroyed';
  });
}

async function run() {
  await signIn();
  const before = await listed();
  console.error(`  before: ${before.filter(({ status }) => status === 'open').length} open sessions`);

  const { items: profiles } = await api('GET', '/provider-profiles');
  const profile = profiles.find(({ name }) => name === HOSTED_PROFILE);
  // The steps for profiles make their own.
  const makesOne = HOSTED_STEPS?.split(',').every((step) => step.startsWith('profile-'));
  assert.ok(profile || makesOne, `there is no profile ${HOSTED_PROFILE}`);
  if (profile?.disabled) {
    undo.push(['the profile', () => api('POST', `/provider-profiles/${profile.id}/disable`)]);
    await api('POST', `/provider-profiles/${profile.id}/enable`, {});
  }
  let connector;
  if (HOSTED_CONNECTOR_URL) {
    connector = await api('POST', '/connectors', {
      ...{ name: `batch3-${tag}`, displayName: `Batch3 ${tag}`, scope: 'personal', transport: 'http' },
      ...{ url: HOSTED_CONNECTOR_URL, auth: 'none' },
      policy: { defaultEffect: 'ask', allowReadOnly: false, locked: false },
    });
    undo.push(['the connector', () => api('DELETE', `/connectors/${connector.id}`)]);
    await api('POST', `/connectors/${connector.id}/refresh`);
  }
  await page.reload();

  if (HOSTED_STEPS) {
    await steps(HOSTED_STEPS.split(','), {
      ...{
        page,
        api,
        check,
        eventually,
        picture,
        harness,
        tag,
        profile,
        undo,
        end,
        sidebar,
        org: HOSTED_ORG,
        drawing,
        uploaded,
        connector,
        chooseRepository,
      },
      kind: HOSTED_HARNESS,
      account: HOSTED_ACCOUNT,
      newChat: async () => {
        await chooseAll(profile);
        if (connector) await chooseConnector(connector);
      },
    });
    await check('nothing changed for the other sessions', () => unchanged(before));
    return;
  }

  if (isFirst) {
    await sidebar().getByRole('link', { name: 'New chat' }).click();
    await button(page, 'Attach images').waitFor();
    await check('files that are too large or no pictures are refused with a reason', refusals);
  }

  const first = await drawing('png');
  await newChat(connector, profile, first);
  let result;
  await check(`the model sees a PNG from the page for a new chat: ${first.says}`, async () => {
    result = await turn('PNG');
    saw(result, [first]);
    await look(page, picture('answer'));
  });
  await check('the session and its first turn carry the model and the effort low', async () => {
    carries(result, 'low');
    const { model, reasoningEffort } = await session();
    assert.deepEqual([model, reasoningEffort], [harness.id, 'low']);
  });
  await check('the picture is small, opens larger, and is still there after a reload', () =>
    seen('picture.png'),
  );
  await check('the details of the session are true', () => sections(connector, profile));

  if (isFirst) {
    await check('the changes of the agent are listed, with what is in each file', async () => {
      await send(
        page,
        `Append the line "heron ${tag}" to the file README, and create notes/today.md with the line ` +
          `"Written by the agent". Do not commit anything. Then reply "ok" only.`,
      );
      await turn('edit');
      await changes();
    });
    await check('the sidebar says that the agent waits, and that there is a new answer', async () => {
      await chooseMode(page, 'Ask');
      await send(
        page,
        `Run exactly this one command, then reply "ok" only: git switch -c batch3-local && git add README && ` +
          `git -c user.name=Batch3 -c user.email=batch3@example.test commit -m "Change the readme"`,
      );
      await marks();
      await sidebar().getByRole('link', { name: 'Settings', exact: true }).click();
      await turn('commit');
      await row().getByTitle('New answer').waitFor({ timeout: 45_000 });
      await look(page, picture('unread'));
      await row().getByRole('link').click();
      await log(page).waitFor();
      await row().getByTitle('New answer').waitFor({ state: 'detached' });
      await page.waitForTimeout(2_000);
      await sidebar().getByRole('link', { name: 'Settings', exact: true }).click();
      await page.waitForTimeout(17_000);
      assert.equal(await row().getByTitle('New answer').count(), 0);
      await row().getByRole('link').click();
      await log(page).waitFor();
      await chooseMode(page, 'Auto');
    });
    await check('a local commit is shown, and nothing was pushed', committed);
    await check('the session is grouped, pinned, unpinned, renamed and found', navigation);
    await check('the session, the drawer and the efforts on a phone', phone);
    await check('a budget for the project is shown', budget);
    await page.goto(`${WEB_URL}/o/${HOSTED_ORG}/sessions/${sessionId}`);
    await button(page, /^Model:/).waitFor();
  }

  const [how, effort] = isFirst ? ['paste', 'High'] : ['drop', 'Medium'];
  const others = [await drawing('jpeg'), await drawing('webp'), await drawing('gif')];
  const says = others.map((one) => one.says).join('; ');
  await check(
    `the model sees a JPEG, a WebP and a GIF of one message in the chat (${how}): ${says}`,
    async () => {
      await chooseEffort(effort);
      await hand(others, how);
      for (const { file } of others) await uploaded(file.name);
      await send(page, LOOK);
      result = await turn('three pictures');
      saw(result, others);
      await seen('picture.gif');
    },
  );
  await check(`the turn carries the effort ${effort}, chosen in the chat`, () => {
    carries(result, effort.toLowerCase());
  });

  if (isFirst) {
    await check('archived from the sidebar, it is only among all sessions', async () => {
      await act('Archive…');
      await page.getByRole('alertdialog').getByRole('button', { name: 'Archive', exact: true }).click();
      await row().waitFor({ state: 'detached' });
      await sidebar().getByRole('link', { name: 'All sessions' }).click();
      await button(page, 'Archived').click();
      await content(page)
        .getByRole('list', { name: 'Sessions' })
        .getByRole('link', { name: title })
        .waitFor();
      await look(page, picture('archived'));
    });
  }

  await check('nothing changed for the other sessions', () => unchanged(before));
}

/** Of those that had nothing to do. Others can be at work at the same time, and theirs go on. */
async function unchanged(before) {
  const after = await listed();
  const atRest = before.filter(({ machine }) => [null, 'paused', 'destroyed'].includes(machine));
  for (const one of atRest)
    // New sessions push the oldest ones out of the list. Only the list says what is pinned.
    assert.deepEqual(
      after.find(({ id }) => id === one.id) ?? {
        ...inShort(await api('GET', `/sessions/${one.id}`)),
        pinned: one.pinned,
      },
      one,
    );
}

try {
  await run();
} catch (error) {
  failed.push('the run');
  problems.push(error.stack);
  await page?.screenshot({ path: `/tmp/walk-through/${picture('stopped')}.png` }).catch(() => {});
}
// Whatever happened: what was changed goes back, and the machine must go.
if (sessionId) {
  undo.push(['the session', () => end(sessionId)]);
}
for (const [what, work] of undo.reverse()) {
  await work().then(
    () => done(`cleaned up: ${what}`),
    (error) => {
      failed.push(`cleaning up ${what}`);
      problems.push(`NOT CLEANED UP: ${what}: ${error.message}`);
    },
  );
}
await browser.close();
for (const problem of problems) console.error(problem);
console.error(failed.length === 0 ? 'every check passed' : `failed: ${failed.join('; ')}`);
process.exitCode = problems.length === 0 ? 0 : 1;
