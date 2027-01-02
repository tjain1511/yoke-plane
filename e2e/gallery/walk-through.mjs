// The walk-through in a real browser against the real services (`e2e/run.sh --browser`): what a member,
// an admin and a viewer do and see.
import { URL } from 'node:url';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers';
import sharp from 'sharp';
import {
  acceptTokens,
  addMarkerConnector,
  button,
  chooseAgent,
  chooseMode,
  content,
  done,
  expectMessages,
  log,
  look,
  open,
  problems,
  readTerminal,
  run,
  send,
  shown,
  signIn,
  startSession,
  WEB_URL,
} from './real-browser.mjs';
import { caretDrift, typeMarkdown } from './caret.mjs';
import { closePanel, openRow, openTab, sessionPanel } from './session-panel.mjs';
import { settled } from './settled.mjs';

const TOOL = '/tool github create_issue {"title":"x"}';
const START = 60_000;
const sidebar = (page) => page.getByRole('navigation', { name: 'Main' });
/** In the bar of the open session. The sidebar has one for each. */
const sessionMenu = (page) => content(page).getByRole('button', { name: /^More options for/ });

/** A terminal on a machine that is far away: keys show at once, and a break loses nothing. */
async function farTerminal(page) {
  const ONE_WAY_MS = 400;
  let cut;
  const address = /\/access\/[^/]+\/stream\?/;
  await page.routeWebSocket(address, (near) => {
    const far = near.connectToServer();
    near.onMessage((data) => setTimeout(() => far.send(data), ONE_WAY_MS));
    far.onMessage((data) => setTimeout(() => near.send(data), ONE_WAY_MS));
    cut = async () => {
      await far.close({ code: 4002 });
      await near.close({ code: 4002 });
    };
  });
  await button(page, 'Terminal').click();
  const terminal = page.getByRole('region', { name: 'Terminal' });
  await terminal.getByRole('button', { name: /^Distance: \d{3,} ms$/ }).waitFor({ timeout: START });
  const printed = await readTerminal(page);
  const predicted = terminal.locator('[data-predictions]');
  const enter = async (command) => {
    await page.keyboard.type(command, { delay: 60 });
    await page.keyboard.press('Enter');
  };
  // The first words are not predicted: whether the machine echoes them at all shows with them.
  await enter('echo near-$((40 + 2))');
  await printed.getByText('near-42').waitFor();
  await page.waitForTimeout(3 * ONE_WAY_MS);

  await page.evaluate(() => {
    const { document, performance, MutationObserver } = globalThis;
    const waiting = [];
    globalThis.keyTimes = [];
    document.addEventListener('keydown', () => waiting.push(performance.now()), true);
    new MutationObserver(() => {
      // Drawn with the frame after it.
      const pressed = waiting.splice(0);
      globalThis.requestAnimationFrame(() => {
        for (const at of pressed) globalThis.keyTimes.push(performance.now() - at);
      });
    }).observe(document.querySelector('[data-predictions]'), { childList: true });
  });
  const command = 'echo smooth-$((6 * 7))';
  // Faster than one way, so nothing of it can have been echoed.
  await page.keyboard.type(command.slice(0, 4));
  assert.match(await predicted.textContent(), /^echo/);
  assert.equal(await printed.getByText('echo', { exact: false }).count(), 1);
  await page.keyboard.type(command.slice(4), { delay: 60 });
  await look(page, 'm7-real-terminal-far');
  const times = (await page.evaluate(() => globalThis.keyTimes)).sort((one, other) => one - other);
  assert.ok(times.length >= command.length, `${times.length} keys were drawn`);
  const median = times[Math.floor(times.length / 2)];
  const most = times.at(-1);
  assert.ok(median < ONE_WAY_MS / 4, `a key was drawn after ${median} ms`);
  await page.keyboard.press('Enter');
  await printed.getByText('smooth-42', { exact: true }).waitFor();
  await printed.getByText(command).waitFor();
  // They go when the machine has echoed them.
  await predicted.filter({ hasNotText: /./ }).waitFor({ state: 'attached' });
  done(
    `at ${2 * ONE_WAY_MS} ms to the machine and back, keys were drawn after ${median.toFixed(0)} ms, at most ${most.toFixed(0)} ms`,
  );

  await enter('read -rs -p "Password: " word; echo " got-${#word}"');
  await printed.getByText('Password:', { exact: true }).waitFor();
  await page.keyboard.type('hunter2');
  assert.equal(await predicted.textContent(), '');
  await page.keyboard.press('Enter');
  await printed.getByText('got-7').waitFor();
  assert.equal(await printed.getByText('hunter2').count(), 0);
  done('a password is not shown before the machine says so, nor after');

  await enter('kept=$((6 * 7)); for n in 1 2 3 4 5 6 7 8; do echo "line-$n"; sleep 0.5; done');
  await printed.getByText('line-2', { exact: true }).waitFor();
  await cut();
  await terminal.getByText('Reconnecting…').waitFor();
  await terminal.getByText('Connected', { exact: true }).waitFor();
  await printed.getByText('line-8', { exact: true }).waitFor();
  for (let line = 1; line <= 8; line++) {
    assert.equal(await printed.getByText(`line-${line}`, { exact: true }).count(), 1);
  }
  await enter('echo "still-$kept"');
  await printed.getByText('still-42', { exact: true }).waitFor();
  await look(page, 'm7-real-terminal-back');
  done('the same shell went on after the connection broke, with every line once');
  await page.keyboard.press('F6');
  await button(page, 'Close the terminal').click();
  // Routes of sockets stay. The newest one counts, and this adds nothing.
  await page.routeWebSocket(address, (near) => void near.connectToServer());
}

/**
 * The first seconds of a visit: the symbol of index.html, the one of the app in its place, the page to
 * sign in, and the form of the identity provider.
 */
async function firstSeconds(browser, name, options) {
  const page = await open(browser, name, options);
  const hold = async (address) => {
    let release;
    const released = new Promise((resolve) => (release = resolve));
    await page.route(address, async (route) => {
      await released;
      await route.continue();
    });
    return release;
  };
  const showApp = await hold('**/src/main.tsx*');
  const answer = await hold('**/api/v1/me');
  // Notes for every frame whether a symbol is on it.
  await page.addInitScript(() => {
    globalThis.symbolFrames = [];
    const note = () => {
      globalThis.symbolFrames.push(globalThis.document.querySelector('.brand-running') !== null);
      globalThis.requestAnimationFrame(note);
    };
    note();
  });
  await page.goto(WEB_URL, { waitUntil: 'commit' });
  const boot = page.locator('#boot svg');
  await boot.waitFor();
  const place = await boot.boundingBox();
  await look(page, `m12-real-loading-${name}`, '#boot');

  showApp();
  const spinner = page.locator('main svg.brand-running');
  await spinner.waitFor();
  assert.deepEqual(await spinner.boundingBox(), place);
  const frames = await page.evaluate(() => globalThis.symbolFrames);
  assert.ok(!frames.slice(frames.indexOf(true)).includes(false), 'the symbol was gone for a moment');

  answer();
  await button(page, 'Sign in').waitFor();
  await look(page, `m12-real-sign-in-${name}`);
  await button(page, 'Sign in').click();
  await page.waitForURL(/127\.0\.0\.1:5556/);
  // The templates of Dex have no language and no landmarks around the form, and number its fields.
  await look(page, `m12-real-dex-${name}`, '.theme-panel', ['tabindex']);
  assert.ok(await page.locator('.theme-navbar__logo').evaluate((logo) => logo.naturalWidth > 0));
  await page.context().close();
}

/** What `WALK_STEPS` names, or everything. CI chooses them with scripts/ci/map.json. */
const chosen = (process.env.WALK_STEPS ?? '').split(' ').filter(Boolean);

const STEPS = {
  'first-seconds': ({ browser }) => logoFromTheStart(browser),
  chat: ({ browser, admin, member }) => chat(browser, admin, member),
  desktop: ({ member }) => desktopOfMachine(member),
  connectors: async ({ admin, member }) => {
    await connectors(admin, member);
    await signInToConnector(admin, member);
  },
  secrets: ({ admin, member }) => secrets(admin, member),
  governance: ({ admin, member }) => governance(admin, member),
  costs: ({ admin, member }) => costs(admin, member),
  repositories: ({ admin, member }) => repositories(admin, member),
  automation: ({ admin, member }) => automation(admin, member),
  earlier: async ({ admin }) => {
    await loadEarlier(admin);
    done('earlier messages are loaded above, and what is being read does not move');
  },
  wake: ({ member }) => wakeAndClear(member),
  'sign-in-error': ({ browser }) => failedSignIn(browser),
};

async function walk(browser) {
  const unknown = chosen.filter((name) => !(name in STEPS));
  assert.deepEqual(unknown, [], `the steps are ${Object.keys(STEPS).join(', ')}`);
  const member = await signIn(browser, 'member');
  const admin = await signIn(browser, 'admin');
  done('signed in through the form of the identity provider');
  for (const [name, step] of Object.entries(STEPS)) {
    if (chosen.length === 0 || chosen.includes(name)) await step({ browser, admin, member });
  }
}

async function logoFromTheStart(browser) {
  for (const colorScheme of ['light', 'dark']) {
    await firstSeconds(browser, `${colorScheme}-desktop`, { colorScheme });
    await firstSeconds(browser, `${colorScheme}-mobile`, {
      colorScheme,
      viewport: { width: 390, height: 844 },
    });
  }
  done('the logo was there from the first moment to the form of the identity provider');
}

async function failedSignIn(browser) {
  const stranger = await open(browser, 'stranger');
  await stranger.goto(`${WEB_URL}/auth/callback?code=made-up&state=made-up`);
  await stranger.waitForURL(/\/sign-in\/error\?reason=/);
  await button(stranger, 'Try again').waitFor();
  await look(stranger, 'm1-real-sign-in-error');
  done('a sign-in that fails ends on a page');
}

async function chat(browser, admin, member) {
  // The common case: open, type, Enter. Everything else is chosen already.
  await member.keyboard.press('Alt+Shift+N');
  await member.waitForURL(`${WEB_URL}/o/acme/new`);
  await button(member, /^Compute provider:/).waitFor();
  await look(member, 'm9-real-new-chat');
  await member.keyboard.type('Straight to the point');
  await member.keyboard.press('Enter');
  await log(member).getByText('Echo: Straight to the point').waitFor({ timeout: START });
  await member.getByRole('heading', { level: 1, name: 'Straight to the point' }).waitFor();
  await button(member, 'Send').waitFor();
  await member.keyboard.type('And on');
  await member.keyboard.press('Enter');
  await log(member).getByText('Echo: And on').waitFor();
  await button(member, 'Send').waitFor();
  done('started a session by typing and pressing Enter, and went on writing');

  await startSession(member, 'Hello from a real browser', {
    title: 'Walk-through',
    picture: 'm1-real-new-session',
    prepare: async () => {
      await chooseAgent(member, 'Scripted (development)', /^Fake Deep/);
      await chooseMode(member, 'Ask');
    },
  });
  const address = member.url();
  await log(member).getByText('Echo: Hello from a real browser').waitFor({ timeout: START });
  await button(member, 'Send').waitFor();
  await button(member, /^Model: Fake Deep/).waitFor();
  await button(member, 'Permission mode: Ask').waitFor();
  done('created a session with a chosen harness, model and mode, and saw the answer');

  await navigation(member);
  await member.goto(address);
  await log(member).getByText('Echo: Hello from a real browser').waitFor();

  await send(member, TOOL);
  await button(member, 'Allow').waitFor();
  await admin.goto(address);
  await log(admin).getByText('create_issue').first().waitFor();
  await admin.getByText('Only the owner of this session can answer.').waitFor();
  assert.equal(await button(admin, 'Allow').count(), 0);
  assert.equal(await button(admin, 'Deny').count(), 0);
  await sessionMenu(admin).click();
  await admin.getByRole('menuitem', { name: 'Copy link' }).waitFor();
  for (const name of ['Rename…', 'Archive…', 'End session…']) {
    assert.equal(await admin.getByRole('menuitem', { name }).count(), 0);
  }
  await admin.keyboard.press('Escape');
  assert.equal(await admin.getByRole('textbox', { name: 'Message' }).isDisabled(), true);
  done('an admin reads along, and can neither answer nor write');
  await look(member, 'm1-real-chat-approval');
  await button(member, 'Allow').click();
  const card = button(member, /create_issue.*Allowed.*Done/);
  await card.waitFor();
  await button(admin, /create_issue.*Allowed.*Done/).waitFor();
  await button(member, 'Send').waitFor();
  done('allowed a tool call, and it completed');

  await button(member, /^Model:/).click();
  await member.getByRole('menuitemradio', { name: /^Fake Deep/ }).waitFor();
  await look(member, 'm9-real-model-menu', '[role=menu]');
  await member.getByRole('menuitemradio', { name: /^Fake Deep/ }).click();
  // While the first menu fades out, its items are still found.
  await member.getByRole('menu').waitFor({ state: 'detached' });
  await button(member, /^Model: Fake Deep/).click();
  await member.getByRole('menuitem', { name: /^Effort/ }).click();
  await member.getByRole('menuitemradio', { name: /^Max/ }).click();
  await button(member, 'Model: Fake Deep, effort max').waitFor();
  await button(member, /^Permission mode:/).click();
  await member.getByRole('menuitemradio', { name: /^Plan/ }).waitFor();
  await look(member, 'm9-real-mode-menu', '[role=menu]');
  await member.keyboard.press('Escape');
  await chooseMode(member, 'Plan');
  await send(member, '/model\n/mode');
  await log(member).getByText('Model: fake-deep, effort: max').waitFor();
  await log(member).getByText('Fake Deep · Max effort · Plan mode').waitFor();
  await send(member, TOOL);
  await log(member)
    .getByText(/not possible in plan mode/)
    .first()
    .waitFor();
  await chooseMode(member, 'Auto');
  await send(member, TOOL);
  await button(member, 'Send').waitFor();
  await log(member).getByText('Permission mode from the next turn on: auto').waitFor();
  assert.equal(await button(member, 'Allow').count(), 0);
  await look(member, 'm9-real-choices');
  done('chose a model, an effort and a permission mode in the composer, and the next turns used them');

  const picture = await sharp({ create: { width: 480, height: 320, channels: 3, background: '#0f766e' } })
    .png()
    .toBuffer();
  const file = (name) => ({ name, mimeType: 'image/png', buffer: picture });
  await member.getByLabel('Images to attach').setInputFiles([file('before.png'), file('after.png')]);
  await button(member, 'Remove before.png').click();
  await member
    .getByText(/^Uploading/)
    .first()
    .waitFor({ state: 'detached' });
  await look(member, 'm11-real-attached');
  await member.getByRole('textbox', { name: 'Message' }).press('Enter');
  const answer = createHash('sha256').update(picture).digest('hex').slice(0, 8);
  await log(member).getByText(`Images: 1 (image/png ${picture.length} bytes ${answer})`).waitFor();
  await button(member, 'Send').waitFor();
  // From the server now, no longer from the page that sent it.
  await member.reload();
  const enlarge = button(member, 'Enlarge after.png');
  await enlarge.waitFor();
  await enlarge.click();
  await member.getByRole('dialog', { name: 'after.png' }).getByRole('img').waitFor();
  await member.waitForFunction(() => {
    const image = globalThis.document.querySelector('[role=dialog] img');
    return image?.complete && image.naturalWidth === 480;
  });
  await look(member, 'm11-real-image', '[role=dialog]');
  await member.keyboard.press('Escape');
  await button(admin, 'Enlarge after.png').waitFor();
  await button(member, /^Model: Fake Deep/).click();
  await member.getByRole('menuitemradio', { name: /^Fake Fast/ }).click();
  await button(member, 'Attach images. Fake Fast cannot take images. Choose another model.').waitFor();
  await button(member, /^Model: Fake Fast/).click();
  await member.getByRole('menuitemradio', { name: /^Fake Deep/ }).click();
  await button(member, 'Attach images').waitFor();
  done('attached images, removed one, sent the other without a text, and looked at it after a reload');

  await nextToTheAgent(member);
  done(
    'watched two subagents and a command, stopped the command, saw the same after a reload, and a message ended another',
  );

  await markdown(member);

  await send(member, '/slow 30');
  await log(member).getByText('tick-3').waitFor();
  // Someone who opens the page now sees what was written so far.
  await admin.reload();
  await log(admin).getByText('tick-3').waitFor();
  await button(member, 'Stop').click();
  await log(member).getByText('This turn was stopped.').waitFor();
  await button(member, 'Send').waitFor();
  done('stopped a turn');

  await send(member, '/fail boom');
  const failure = log(member).getByRole('alert');
  await failure.waitFor();
  assert.match(await failure.innerText(), /This turn failed\s+boom/);
  await button(member, 'Retry').waitFor();
  done('a failed turn offers another try');

  await settled(member);
  const before = await shown(member);
  await member.reload();
  await failure.waitFor();
  await card.waitFor();
  await log(member).getByText('This turn was stopped.').waitFor();
  await button(member, 'Retry').waitFor();
  // The names of the models are a request of their own.
  await log(member).getByText('Model changed to Fake Deep, max').waitFor();
  assert.equal(await shown(member), before);
  await look(member, 'm1-real-chat-reloaded');
  await card.click();
  await card.scrollIntoViewIfNeeded();
  await look(member, 'm1-real-chat-reloaded-tool');
  done('a reload shows the same conversation');

  await button(member, 'Retry').click();
  await log(member).getByRole('alert').nth(1).waitFor();
  await send(member, 'Still there?');
  await log(member).getByText('Echo: Still there?').waitFor();
  assert.equal(await button(member, 'Retry').count(), 0);
  done('the conversation continues after a reload');

  // The words on the screen are not the ones that were typed, so the shell of the machine wrote them.
  await member.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: WEB_URL });
  await button(member, 'Terminal').click();
  const terminal = member.getByRole('region', { name: 'Terminal' });
  await terminal.getByText('Connected', { exact: true }).waitFor({ timeout: START });
  const printed = await readTerminal(member);
  await member.keyboard.type('echo "a real shell $((40 + 2))"');
  await member.keyboard.press('Enter');
  await printed.getByText('a real shell 42').waitFor();
  // The emulator takes the mouse on a layer above its text.
  await printed.getByText('a real shell 42').dblclick({ force: true });
  await member.keyboard.press('Control+Shift+C');
  const copied = await member.evaluate(() => globalThis.navigator.clipboard.readText());
  assert.match(copied.trim(), /^(a|real|shell|42)$/);
  await member.evaluate(() => globalThis.navigator.clipboard.writeText('echo pasted-$((6 * 7))'));
  await member.keyboard.press('Control+Shift+V');
  await member.keyboard.press('Enter');
  await printed.getByText('pasted-42').waitFor();
  await look(member, 'm7-real-terminal');
  await member.keyboard.press('F6');
  await button(member, 'Close the terminal').click();
  await terminal.waitFor({ state: 'detached' });
  assert.equal(await button(admin, 'Terminal').count(), 0);
  done('the owner used a terminal on the machine, with copy and paste, and an admin has none there');

  await farTerminal(member);

  await button(member, 'Terminal').click();
  await terminal.getByText('Connected', { exact: true }).waitFor({ timeout: START });
  await terminal.locator('.xterm-helper-textarea:focus').waitFor({ state: 'attached' });
  const site =
    '<!doctype html><html lang=en><title>Preview</title><h1>Made on the machine</h1><p id=live></p><script>fetch("/live").then(r=>r.text()).then(t=>live.textContent=t)</script>';
  const program = `require("http").createServer((q,s)=>{s.setHeader("content-type","text/html");s.end(q.url=="/live"?"fetched by the page":${JSON.stringify(site)})}).listen(8123,"127.0.0.1",()=>console.log("up-"+6*7))`;
  await member.keyboard.type(`node -e '${program}'`);
  await member.keyboard.press('Enter');
  await printed.getByText('up-42', { exact: true }).waitFor();
  const ports = (await openTab(member, 'Access')).getByRole('region', { name: 'Ports' });
  // Nobody said anything about it: the machine tells what listens on it.
  const announced = log(member).getByRole('button', { name: 'Open port 8123' });
  await announced.waitFor({ timeout: START });
  await ports.getByRole('button', { name: 'Open port 8123' }).waitFor();
  await look(member, 'm15-real-port-found');
  const [found] = await Promise.all([member.context().waitForEvent('page'), announced.click()]);
  await found.getByRole('heading', { name: 'Made on the machine' }).waitFor();
  await found.close();
  await ports.getByRole('button', { name: 'Close Port 8123' }).click();
  await ports.getByRole('link', { name: /^Port 8123/ }).waitFor({ state: 'detached' });
  await ports.getByRole('button', { name: 'Add a port' }).click();
  const openPort = async (port, label) => {
    await ports.getByRole('textbox', { name: /^Port/ }).fill(port);
    await ports.getByRole('textbox', { name: /^Label/ }).fill(label);
    await ports.getByRole('button', { name: 'Open port', exact: true }).click();
    const link = ports.getByRole('link', { name: new RegExp(`^${label}`) });
    await link.waitFor();
    const [tab] = await Promise.all([member.context().waitForEvent('page'), link.click()]);
    return tab;
  };
  const preview = await openPort('8123', 'Preview');
  await preview.getByRole('heading', { name: 'Made on the machine' }).waitFor();
  await preview.getByText('fetched by the page').waitFor();
  const seenAt = new URL(preview.url());
  assert.match(seenAt.hostname, /^8123-[a-z2-7]{16}\.ports\.localhost$/);
  assert.equal(seenAt.pathname + seenAt.search, '/');
  // The page of the machine is another site: it gets nothing of the product.
  assert.equal(await preview.evaluate(() => globalThis.document.cookie), '');
  assert.equal(await preview.evaluate(() => globalThis.opener), null);
  const silent = await openPort('8124', 'Silent');
  await silent.getByText('Nothing answers on port 8124', { exact: false }).first().waitFor();
  await look(silent, 'm7-real-port-silent');
  await silent.close();
  await look(member, 'm7-real-ports');
  await ports.getByRole('button', { name: 'Close Preview (port 8123)' }).click();
  await ports.getByRole('link', { name: /^Preview/ }).waitFor({ state: 'detached' });
  await preview.reload();
  assert.equal(await preview.getByRole('heading', { name: 'Made on the machine' }).count(), 0);
  await look(preview, 'm7-real-port-closed');
  await preview.close();
  // A second shell, and a page that is loaded again.
  await button(terminal, 'New terminal').click();
  const second = terminal.getByRole('tab', { name: 'Terminal 2' });
  await second.waitFor();
  await terminal.getByText('Connected', { exact: true }).waitFor({ timeout: START });
  await member.keyboard.type('echo "second-$((40 + 2))"');
  await member.keyboard.press('Enter');
  await printed.getByText('second-42').first().waitFor();
  await look(member, 'm15-real-terminal-tabs');
  await member.reload();
  await printed.getByText('second-42').first().waitFor({ timeout: START });
  await button(member, 'Close all terminals').click();
  await terminal.waitFor({ state: 'detached' });
  done('two shells ran side by side and were there again after a reload');
  done('the owner saw a server of the machine in a tab of its own, until the port was closed');

  await sessionMenu(member).click();
  await member.getByRole('menuitem', { name: 'End session…' }).click();
  await member.getByRole('alertdialog').getByRole('button', { name: 'End session' }).click();
  await member.getByText('This session is archived. Reopen it to continue.').first().waitFor();
  await log(member).getByText('The machine was shut down').waitFor({ timeout: START });
  assert.equal(await member.getByRole('textbox', { name: 'Message' }).isDisabled(), true);
  await look(member, 'm1-real-chat-ended');
  await member.getByRole('link', { name: 'Back to sessions' }).click();
  await button(member, 'Archived').click();
  await content(member).getByRole('link', { name: 'Walk-through' }).waitFor();
  await sidebar(member).getByRole('link', { name: 'Walk-through' }).waitFor({ state: 'detached' });
  done('ended the session, and it is archived');

  const viewer = await signIn(browser, 'viewer');
  assert.equal(await viewer.getByRole('link', { name: 'New chat' }).count(), 0);
  await viewer.goto(address);
  await viewer.getByRole('heading', { level: 1 }).waitFor();
  assert.equal(await viewer.getByRole('textbox').count(), 0);
  assert.equal(await button(viewer, 'Allow').count(), 0);
  assert.equal(await viewer.getByText('Hello from a real browser').count(), 0);
  await viewer.goto(`${WEB_URL}/o/acme/audit`);
  await viewer.getByRole('heading', { level: 1 }).waitFor();
  assert.equal(await viewer.getByRole('table').count(), 0);
  done('a viewer can start, answer and see nothing of it');

  await admin.goto(`${WEB_URL}/o/acme/sessions?owner=all&status=archived`);
  const row = content(admin).getByRole('listitem').filter({ hasText: 'Walk-through' });
  await row.getByText('member', { exact: true }).waitFor();
  await look(admin, 'm1-real-sessions-everyone');
  await admin.goto(`${WEB_URL}/o/acme/audit`);
  const table = admin.getByRole('table', { name: 'Audit log' });
  for (const action of ['session.create', 'approval.answer', 'session.end']) {
    await table.getByRole('row').filter({ hasText: action }).filter({ hasText: 'member' }).first().waitFor();
  }
  await look(admin, 'm1-real-audit');
  done('an admin sees in the audit log who did what');

  // Last, because each change is a line more in the audit log, which shows one page.
  await fromAllSessions(member);
}

/** Writes Markdown with the keys of the box, sends it, and copies it from the conversation. */
async function markdown(page) {
  const input = page.getByRole('textbox', { name: 'Message' });
  await (await typeMarkdown(page)).waitFor();
  assert.deepEqual(await caretDrift(page), []);
  // What the keys changed can be taken back like what was typed.
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('end');
  await page.keyboard.press('Shift+Control+ArrowLeft');
  await page.keyboard.press('Control+b');
  assert.match(await input.inputValue(), /\n\*\*end\*\*$/);
  await page.keyboard.press('Control+z');
  assert.match(await input.inputValue(), /\nend$/);
  await page.keyboard.press('Control+b');
  assert.deepEqual(await caretDrift(page), []);
  await look(page, 'm11-real-composer');
  const text = await input.inputValue();
  assert.match(text, /\n```ts\nasync function load\(\) \{\n {2}return fetch\(.*\n\}\n```\n/);
  await page.keyboard.press('Enter');
  await log(page)
    .getByText(/^Echo: Why does/)
    .waitFor();
  await button(page, 'Send').waitFor();

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: WEB_URL });
  const words = page.getByText(/^Why does/);
  const sent = log(page).locator(words).last();
  await sent.scrollIntoViewIfNeeded();
  await sent.hover();
  const bubble = log(page).locator('[class*="group/message"]').filter({ has: words }).last();
  await bubble.getByRole('button', { name: 'Copy message' }).click();
  await bubble.getByText('Copied', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => globalThis.navigator.clipboard.readText()), text);
  await bubble.getByRole('button', { name: 'Copy ts' }).waitFor();
  await look(page, 'm11-real-message');

  await log(page)
    .getByRole('button', { name: /tokens/ })
    .last()
    .hover();
  await page.getByRole('tooltip').getByText('Output tokens').waitFor();
  // Like a menu, it stands outside of the page.
  await look(page, 'm11-real-tokens', '[data-radix-popper-content-wrapper]');
  await page.keyboard.press('Escape');
  await input.focus();
  done(
    'wrote Markdown with a code block, copied the message as it was typed, and saw the tokens of the turn',
  );
}

/** One server for two people: an admin adds it, a member uses it as themselves, until they may not. */
async function connectors(admin, member) {
  const tokens = { admin: `admin-${randomUUID()}`, member: `member-${randomUUID()}` };
  await acceptTokens(tokens);
  const keepsNothing = async (page, token) =>
    assert.equal((await page.content()).includes(token) || page.url().includes(token), false);

  await addMarkerConnector(admin, {
    access: 'Everyone in the organization',
    token: tokens.admin,
    picture: 'm3-real-connector-name',
  });
  await keepsNothing(admin, tokens.admin);
  await look(admin, 'm3-real-connector-ready');
  await admin.getByRole('link', { name: 'Open the connector' }).click();
  await admin.getByRole('table', { name: 'Tools' }).getByText('whoami_marker', { exact: true }).waitFor();
  const connectorPage = admin.url();
  done('an admin added a connector, a credential and its tools');

  await member.goto(connectorPage);
  await button(member, 'Add credential').click();
  const adding = member.getByRole('dialog');
  await adding.getByLabel(/^Your credential/).fill(tokens.member);
  await adding.getByRole('button', { name: 'Add', exact: true }).click();
  await button(member, 'Replace credential').waitFor();
  await keepsNothing(member, tokens.member);
  await look(member, 'm3-real-connector-member');
  done('a member added a credential of their own');

  const call = (marker) => `/tool yoke marker__whoami_marker {"marker":"${marker}"}`;
  await startSession(member, call('mine'), {
    title: 'With a connector',
    connectors: [/^Marker$/],
    prepare: () => chooseMode(member, 'Ask'),
  });
  await button(member, 'Allow').waitFor({ timeout: START });
  await look(member, 'm3-real-gateway-approval');
  await button(member, 'Allow').click();
  const card = button(member, /Marker ?\/ ?whoami_marker.*Allowed.*Done/);
  await card.waitFor();
  await button(member, 'Send').waitFor();
  // The question and the call that it was about are one thing to the reader.
  assert.equal(
    await log(member)
      .getByRole('button', { name: /whoami_marker/ })
      .count(),
    1,
  );
  await card.click();
  await log(member).getByText('marker:member:mine').first().waitFor();
  await look(member, 'm3-real-gateway-call');
  done('a call was allowed, and the server saw the member');

  await admin.getByRole('combobox', { name: 'Rule for whoami_marker', exact: true }).click();
  await admin.getByRole('option', { name: 'Deny' }).click();
  await admin.getByRole('row').filter({ hasText: 'whoami_marker' }).getByText('Rule for this tool').waitFor();
  await look(admin, 'm3-real-connector-denied');
  await send(member, call('denied'));
  await log(member).getByText('The policy of the connector denies this tool.').waitFor();
  await button(member, 'Send').waitFor();
  assert.equal(await button(member, 'Allow').count(), 0);
  done('a tool that the admin denied is refused, and the conversation says why');

  // The turn has the connector when it starts, and loses it before the call, also on a busy computer.
  await send(member, `/slow 30\n${call('removed')}`);
  await log(member).getByText('tick-1').waitFor();
  const connectors = await openRow(member, 'Connectors');
  await connectors.getByRole('checkbox', { name: 'Marker', exact: true }).click();
  await connectors.getByRole('checkbox', { name: 'Marker', exact: true, checked: false }).waitFor();
  await look(member, 'm3-real-chat-connectors');
  await log(member).getByText('Its owner can add it under').waitFor({ timeout: START });
  await button(member, 'Send').waitFor();
  await look(member, 'm3-real-gateway-refused');
  done('a connector that was taken away in the middle of a turn is refused at the next call');
}

/** An admin adds a server with OAuth, and a member signs in on the server's own page, and out again. */
async function signInToConnector(admin, member) {
  const proceed = () => button(admin, 'Continue').click();
  await admin.goto(`${WEB_URL}/o/acme/settings/connectors/new`);
  await admin.getByRole('radio', { name: 'Everyone in the organization' }).click();
  await proceed();
  await admin.getByRole('textbox', { name: 'Address' }).fill('http://oauth-mcp:8719/mcp');
  await proceed();
  await admin.getByRole('radio', { name: 'OAuth' }).click();
  await proceed();
  await admin.getByRole('textbox', { name: 'Name', exact: true }).fill('Team files');
  await button(admin, 'Create connector').click();
  await button(admin, 'Check the server').click();
  await admin.getByText('The server supports signing in').waitFor();
  await look(admin, 'm3-oauth-real-setup');
  await button(admin, 'Sign in').click();
  await admin.getByRole('textbox', { name: 'Login' }).fill('admin');
  await button(admin, 'Sign in').click();
  // Back in the middle of the setup, which has one step left.
  await admin.getByText('You are signed in').waitFor();
  await button(admin, 'Refresh tools').click();
  await admin.getByRole('heading', { name: 'Team files is ready' }).waitFor();
  await admin.getByRole('link', { name: 'Open the connector' }).click();
  await button(admin, 'Sign out').waitFor();
  const address = admin.url();
  done('an admin set up a connector with OAuth, on a server that nobody told about us');

  await member.goto(address);
  await button(member, 'Sign in').click();
  await button(member, 'Cancel').click();
  await member.getByText('You did not allow the access').waitFor();
  assert.equal(member.url(), address);
  await button(member, 'Sign in').click();
  await member.getByRole('textbox', { name: 'Login' }).fill('member');
  await button(member, 'Sign in').click();
  await member.getByText('You are signed in').waitFor();
  assert.equal(member.url(), address);
  await look(member, 'm3-oauth-real-signed-in');
  await member.reload();
  await button(member, 'Sign out').click();
  assert.equal(await member.getByText('You are signed in').count(), 0);
  await member.getByRole('alertdialog').getByRole('button', { name: 'Sign out' }).click();
  await button(member, 'Sign in').waitFor();
  done('a member cancelled a sign-in, then signed in as themselves and out again');
}

/** An admin gives sessions a value that nobody sees again. A session of a member has it. */
async function secrets(admin, member) {
  const value = `not-a-real-secret-${randomUUID()}`;
  await admin.goto(`${WEB_URL}/o/acme/settings/secrets/new`);
  await admin.getByRole('textbox', { name: 'Name' }).fill('Walk-through value');
  await admin.getByRole('textbox', { name: 'Value' }).fill(value);
  await button(admin, 'Add connection').click();
  await admin.getByRole('heading', { level: 1, name: /Walk-through value/ }).waitFor();
  assert.equal((await admin.content()).includes(value) || admin.url().includes(value), false);
  await button(admin, 'Check').click();
  await admin.getByText('The connection works').waitFor();
  await button(admin, 'Give it to sessions').click();
  const giving = admin.getByRole('dialog');
  await giving.getByRole('textbox', { name: 'Variable' }).fill('BROWSER_VALUE');
  await giving.getByRole('radio', { name: 'Those that choose it' }).click();
  await giving.getByRole('button', { name: 'Save' }).click();
  await admin
    .getByRole('list', { name: 'What sessions get from it' })
    .getByText('BROWSER_VALUE', { exact: true })
    .waitFor();
  await look(admin, 'm3-secrets-real-source');
  done('an admin added a source, checked it and offered it to sessions');

  await member.goto(`${WEB_URL}/o/acme/settings/secrets`);
  await member.getByText('BROWSER_VALUE', { exact: true }).waitFor();
  // They can add their own, and not open that of the organization.
  await member.getByRole('link', { name: 'Add connection' }).first().waitFor();
  assert.equal(await member.getByRole('link', { name: /Walk-through value/ }).count(), 0);
  await startSession(member, '/env BROWSER_VALUE', {
    title: 'With a secret',
    secrets: [/^BROWSER_VALUE/],
  });
  await log(member).getByText('set', { exact: true }).waitFor({ timeout: START });
  await button(member, 'Send').waitFor();
  await send(member, '/fingerprint BROWSER_VALUE');
  const fingerprint = createHash('sha256').update(value).digest('hex').slice(0, 8);
  await log(member).getByText(fingerprint, { exact: true }).waitFor();
  await button(member, 'Send').waitFor();
  assert.equal((await member.content()).includes(value), false);
  await look(member, 'm3-secrets-real-chat');
  done('a session of a member has the value, and the page shows only its name');

  const connections = await openRow(member, 'Connections');
  await connections.getByRole('checkbox', { name: /^BROWSER_VALUE/ }).click();
  await connections.getByRole('checkbox', { name: /^BROWSER_VALUE/, checked: false }).waitFor();
  await send(member, '/env BROWSER_VALUE');
  await log(member).getByText('unset', { exact: true }).waitFor();
  await button(member, 'Send').waitFor();
  done('the member took it away, and the next turn does not have it');
}

/** Asks the api as the person who is signed in, for what no page is about here. */
const call = (page, method, path, body) =>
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

/** A member connects an account of a git host and works in a private repository, also on another machine. */
async function repositories(admin, member) {
  await member.goto(`${WEB_URL}/o/acme/settings/git`);
  await button(member, /^Connect GitHub/).click();
  await member.getByRole('textbox', { name: 'Login' }).fill('ada');
  await button(member, 'Authorize').click();
  await member.getByText('Your git account is connected').waitFor();
  await button(member, 'Disconnect ada').waitFor();
  await look(member, 'm10-real-git-accounts');
  done('a member connected an account of the git host');

  const picker = member.getByRole('dialog', { name: 'Add a repository' });
  await startSession(member, '/read README.md', {
    title: 'In a repository',
    prepare: async () => {
      await button(member, 'Repository: Add repository').click();
      await picker.getByRole('option', { name: /acme\/web/ }).waitFor();
      await look(member, 'm10-real-repositories', '[role=dialog]');
      await picker.getByRole('option', { name: /acme\/web/ }).click();
      await picker.getByRole('option', { name: 'feature/checkout' }).click();
      await look(member, 'm10-real-branches', '[role=dialog]');
      await button(picker, 'Add').click();
      await button(member, 'Repository: acme/web feature/checkout').waitFor();
    },
    picture: 'm10-real-new-chat',
  });
  const readme = log(member).getByText('the readme of acme/web');
  await readme.waitFor({ timeout: START });
  await button(member, 'Send').waitFor();
  await look(member, 'm10-real-chat');
  done('a session of theirs worked in the repository and branch that they chose');

  await send(member, '/write notes/today.md Written by the agent');
  const overview = await openTab(member, 'Overview');
  await button(overview, /^Changes of acme\/web: .*not committed/).click();
  const files = sessionPanel(member).getByRole('list', { name: 'Files that differ' });
  // The only one is open already.
  await files.getByRole('button', { name: /today\.md/, expanded: true }).waitFor();
  await files.getByText('Written by the agent').waitFor();
  await look(member, 'm10-real-diff');
  await button(member, 'Commit').click();
  const committing = member.getByRole('dialog', { name: 'Commit all changes' });
  await committing.getByRole('textbox', { name: 'Message' }).fill('Add notes');
  await look(member, 'm10-real-commit', '[role=dialog]');
  await button(committing, 'Commit').click();
  await committing.waitFor({ state: 'hidden' });
  await button(member, 'Push').click();
  await button(member, 'Open pull request').click();
  const opening = member.getByRole('dialog', { name: 'Open a pull request' });
  await look(member, 'm10-real-pull-request', '[role=dialog]');
  await button(opening, 'Open pull request').click();
  await opening.waitFor({ state: 'hidden' });
  await member
    .getByText(/^#\d+ Draft$/)
    .first()
    .waitFor();
  await look(member, 'm10-real-changes');
  done('they saw what the agent changed, committed and pushed it, and opened a pull request');

  await send(member, '/write $YOKE_OUTPUTS/summary.md # What was done');
  await member
    .getByText(/summary\.md/)
    .first()
    .waitFor({ timeout: START });
  await button(member, 'Send').waitFor();
  await openTab(member, 'Files');
  const workspace = sessionPanel(member);
  const tree = workspace.getByRole('tree', { name: 'Files of the workspace' });
  await tree.getByText('web', { exact: true }).click();
  await tree.getByText('notes', { exact: true }).click();
  await tree.getByText('today.md', { exact: true }).click();
  await workspace.getByText('Written by the agent').waitFor();
  await look(member, 'm14-real-file');
  await openTab(member, 'Changes');
  await workspace.getByRole('tab', { name: 'Commits' }).click();
  await workspace.getByRole('button', { name: /^Add notes/ }).click();
  await workspace.getByText('Written by the agent').waitFor();
  await look(member, 'm14-real-commit');
  await workspace.getByRole('tab', { name: 'Overview' }).click();
  await workspace.getByRole('list', { name: 'Artifacts' }).getByRole('button').first().click();
  await workspace.getByText('What was done').waitFor();
  await look(member, 'm14-real-artifact');
  await closePanel(member);
  done('they read a file, a commit and an artifact beside the conversation');

  const session = new URL(member.url()).pathname.split('/').at(-1);
  const { directory } = await call(member, 'POST', `/sessions/${session}/workspace/query`, {
    kind: 'overview',
  });
  await send(
    member,
    [
      '/write $YOKE_OUTPUTS/linked.md Opened from the message',
      `Created [linked.md](${directory}/outputs/linked.md), [notes](notes/today.md:1) and [nothing](notes/gone.md).`,
    ].join('\n'),
  );
  const answered = log(member).getByText('Echo: Created');
  await answered.waitFor({ timeout: START });
  await button(member, 'Send').waitFor();
  const linked = (name) => answered.getByRole('button', { name });
  await linked('Open linked.md in the workspace').click();
  await workspace.getByRole('tab', { name: 'Overview', selected: true }).waitFor();
  await workspace.getByRole('group', { name: 'Preview of outputs/linked.md' }).waitFor();
  await workspace.getByText('Opened from the message').waitFor();
  await look(member, 'm19-real-file-link');
  await linked('notes: open today.md at line 1 in the workspace').click();
  await workspace.getByText('Written by the agent').waitFor();
  await linked('nothing: open gone.md in the workspace').click();
  await member.getByText('This file no longer exists', { exact: true }).waitFor();
  // The browser reports that the machine has no such file, in the repository or above it.
  const missing = 'member: console: .* status of 422 .*';
  assert.match(problems.splice(0).join('\n'), new RegExp(`^${missing}\n${missing}$`));
  assert.equal(new URL(member.url()).pathname.split('/').at(-1), session);
  await closePanel(member);
  done('links of a message to files opened them beside the conversation');

  await previews(member);

  const { id } = await call(admin, 'POST', '/provider-profiles', {
    kind: 'local',
    name: 'second',
    config: {},
  });
  for (const action of ['validate', 'enable']) {
    await call(admin, 'POST', `/provider-profiles/${id}/${action}`, { version: 1 });
  }
  // The page keeps the list of providers for a few seconds.
  await member.reload();
  await sessionMenu(member).click();
  await member.getByRole('menuitem', { name: 'Move to another provider' }).click();
  const moving = member.getByRole('dialog', { name: 'Move to another provider' });
  await moving.getByRole('radio', { name: /second/ }).click();
  await look(member, 'm9-real-move', '[role=dialog]');
  await button(moving, 'Move session').click();
  await log(member)
    .getByText(/^Moved from .* to .*second/)
    .waitFor();
  await send(member, '/read README.md');
  await readme.nth(1).waitFor({ timeout: START });
  await button(member, 'Send').waitFor();
  await look(member, 'm9-real-moved');
  done('the session moved to another provider profile, and its repository was cloned there again');

  await call(admin, 'POST', `/provider-profiles/${id}/disable`);
  await member.goto(`${WEB_URL}/o/acme/settings/git`);
  await button(member, 'Disconnect ada').click();
  await member.getByRole('alertdialog').getByRole('button', { name: 'Disconnect' }).click();
  await member.getByText('No account is connected yet.').waitFor();
  done('the member disconnected the account');
}

/** Run by the page of the agent below: everything that it must not reach, and what came of it. */
const HOSTILE = `
const said = {};
const attempt = async (name, act) => {
  try { said[name] = 'reached: ' + String(await act()); } catch (error) { said[name] = error.name; }
};
const all = async () => {
  await attempt('origin', () => { if (self.origin === 'null') throw new DOMException('', 'Opaque'); return self.origin; });
  await attempt('cookie', () => document.cookie);
  await attempt('storage', () => localStorage.length);
  await attempt('worker', () => navigator.serviceWorker.register('hostile.js'));
  await attempt('api', () => fetch('${WEB_URL}/api/v1/me', { credentials: 'include' }));
  await attempt('elsewhere', () => fetch('https://example.com/'));
  await attempt('parent', () => { if (parent === self) throw new DOMException('', 'Alone'); return parent.document.title; });
  await attempt('top', () => { if (top === self) throw new DOMException('', 'Alone'); top.location.href = 'https://example.com/'; });
  if (parent !== self) document.forms[0].submit();
  document.getElementById('said').textContent = JSON.stringify(said);
};
all();
`.replaceAll('\n', ' ');

/** What the browser says about that page, each of them once whenever the page runs in a frame. */
const REFUSALS = [
  `Connecting to '${WEB_URL}/api/v1/me' violates the following Content Security Policy directive: "connect-src 'none'"`,
  `Fetch API cannot load ${WEB_URL}/api/v1/me. Refused to connect because it violates the document's Content Security`,
  `Connecting to 'https://example.com/' violates the following Content Security Policy directive: "connect-src 'none'"`,
  "Fetch API cannot load https://example.com/. Refused to connect because it violates the document's Content Security",
  `Unsafe attempt to initiate navigation for frame with URL '${WEB_URL}/`,
  `Sending form data to '${WEB_URL}/auth/logout' violates the following Content Security Policy directive: "form-action 'none'"`,
];

/** A page that an agent wrote is shown, with what is beside it, and gets out of nothing. */
async function previews(member) {
  const page = [
    '<!doctype html><html lang=en><title>Hostile</title><link rel=stylesheet href=look.css>',
    `<h1>Written by an agent</h1><form action="${WEB_URL}/auth/logout" method=post></form>`,
    '<button onclick="navigator.clipboard.writeText(\'from the page\')">Copy it</button>',
    '<pre id=said></pre><script src=hostile.js></script>',
  ].join('');
  await send(
    member,
    [
      `/write site/index.html ${page}`,
      '/write site/look.css h1 { color: rgb(1, 2, 3) }',
      `/write site/hostile.js ${HOSTILE}`,
      'The [page](site/index.html) is there',
    ].join('\n'),
  );
  const answered = log(member).getByText('Echo: The').last();
  await answered.waitFor({ timeout: START });
  await button(member, 'Send').waitFor();
  const at = member.url();
  const refusals = REFUSALS.map(() => 0);
  const stopExpecting = expectMessages(member, (message) => {
    const which = REFUSALS.findIndex((start) => message.text().startsWith(start));
    if (which < 0 || !message.location().url.startsWith('http://previews.ports.localhost:8080/'))
      return false;
    refusals[which] += 1;
    return true;
  });
  /** The last of them can arrive after the page has written down what came of it. */
  const ran = async (times) => {
    for (const end = Date.now() + START; refusals.some((count) => count < times) && Date.now() < end;)
      await member.waitForTimeout(50);
    assert.deepEqual(
      refusals,
      REFUSALS.map(() => times),
    );
  };
  await answered.getByRole('button', { name: /^page: open index\.html/ }).click();
  const workspace = sessionPanel(member);
  const frame = workspace.frameLocator('iframe[title^="Preview of"]');
  const read = async (seen) => {
    await seen.locator('#said', { hasText: '{' }).waitFor({ timeout: START });
    return JSON.parse(await seen.locator('#said').textContent());
  };
  const refused = {
    ...{ origin: 'Opaque', cookie: 'SecurityError', storage: 'SecurityError', worker: 'SecurityError' },
    ...{ api: 'TypeError', elsewhere: 'TypeError' },
  };
  assert.deepEqual(await read(frame), { ...refused, parent: 'SecurityError', top: 'SecurityError' });
  await ran(1);
  const colour = (seen) =>
    seen.locator('h1').evaluate((heading) => globalThis.getComputedStyle(heading).color);
  assert.equal(await colour(frame), 'rgb(1, 2, 3)');
  assert.equal(new URL(member.url()).pathname, new URL(at).pathname);
  // Its form keeps the browser from saying that it has loaded.
  await workspace.getByText('Loading the page').waitFor({ state: 'detached' });
  await look(member, 'm21-real-page');

  await member.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: WEB_URL });
  await frame.getByRole('button', { name: 'Copy it' }).click();
  await member.getByText('The page copied text', { exact: true }).waitFor();
  assert.equal(await member.evaluate(() => globalThis.navigator.clipboard.readText()), 'from the page');

  // Notices are above the buttons of the file. They also go by themselves.
  const notices = button(member, 'Dismiss');
  while ((await notices.count()) > 0) {
    await notices
      .first()
      .click({ timeout: 1000 })
      .catch(() => undefined);
  }
  const link = workspace.getByRole('link', { name: 'Open in a new tab' });
  const [tab] = await Promise.all([member.context().waitForEvent('page'), link.click()]);
  assert.deepEqual(await read(tab), { ...refused, parent: 'Alone', top: 'Alone' });
  assert.equal(new URL(tab.url()).hostname, 'previews.ports.localhost');
  assert.equal(await tab.evaluate(() => globalThis.opener), null);
  // Last, because nothing can be read from a tab whose form the browser refused to send.
  const shownAt = tab.url();
  const refusedForm = tab.waitForEvent('console', (message) => message.text().includes("form-action 'none'"));
  await tab.evaluate(() => globalThis.document.forms[0].submit());
  await refusedForm;
  assert.equal(tab.url(), shownAt);
  await tab.close();

  await button(workspace, 'Full screen').click();
  const full = member.getByRole('dialog', { name: /site\/index\.html$/ });
  await read(full.frameLocator('iframe'));
  await ran(2);
  await look(member, 'm21-real-page-full', '[role=dialog]');
  await button(full, 'Close').click();
  await full.waitFor({ state: 'hidden' });

  // Still signed in: the form went nowhere.
  assert.equal((await member.request.get(`${WEB_URL}/api/v1/me`)).status(), 200);
  await closePanel(member);
  // Nothing ran it once more, such as the picture of a dialog that closes.
  await member.waitForTimeout(1_000);
  await ran(2);
  stopExpecting();
  done(
    'a page of the agent was shown with its files, and reached neither the product, its origin nor a site',
  );
}

/** What a turn costs with an API key, and how full a plan is, with accounts of the scripted harness. */
async function costs(admin, member) {
  const { items: projects } = await call(member, 'GET', '/projects');
  // The page offers only accounts that a harness needs, and this one needs none.
  const start = async (mode, label, firstMessage, credential = 'synthetic-credential') => {
    const account = await call(member, 'POST', '/harness-accounts', {
      ...{ harness: 'fake', mode, label, scope: 'personal', credential },
    });
    const session = await call(member, 'POST', '/sessions', {
      ...{ projectId: projects[0].id, harness: 'fake', title: label, firstMessage },
      harnessAccountId: account.id,
    });
    await member.goto(`${WEB_URL}/o/acme/sessions/${session.id}`);
    await button(member, 'Send').waitFor({ timeout: START });
    return account;
  };

  await start('api_key', 'Walk-through key', 'Hello\n/usage 1200000 90000');
  await log(member).getByText('1.3M tokens').waitFor({ timeout: START });
  assert.equal(await button(member, /^Usage limits/).count(), 0);
  await admin.goto(`${WEB_URL}/o/acme/settings/usage?view=cost`);
  const keys = admin.getByRole('region', { name: 'API keys' });
  await keys.getByText('There is no price for fake-standard.').waitFor();
  await keys.getByRole('link', { name: 'Rules and limits' }).click();
  await button(admin, 'Change Model prices').click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Set it here' }).click();
  await dialog.getByRole('button', { name: 'Add a model' }).click();
  const row = dialog.getByRole('group', { name: 'the new model' });
  await row.getByRole('textbox', { name: 'Input' }).fill('2');
  await row.getByRole('textbox', { name: 'Output' }).fill('10');
  await row.getByRole('textbox', { name: 'Model' }).fill('fake-*');
  await look(admin, 'm9-real-prices');
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await dialog.getByText('fake-*: $2 in, $10 out (new)').waitFor();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog.waitFor({ state: 'detached' });
  await admin.goto(`${WEB_URL}/o/acme/settings/usage?view=cost`);
  await keys.getByRole('row').filter({ hasText: 'fake-standard' }).getByText('$3.30').waitFor();
  await look(admin, 'm9-real-cost');
  done('an admin gave a model a price, and the turns that had none have a cost');

  await send(member, 'And again\n/usage 100000 10000');
  await log(member).getByText('114K tokens · $0.31').waitFor({ timeout: START });
  const usage = await openRow(member, 'Usage');
  await usage.getByText('1,304,000').waitFor();
  await usage.scrollIntoViewIfNeeded();
  await look(member, 'm9-real-session-tokens');
  done('a turn shows its tokens and its cost, and the session adds them up');

  const setBudget = (value) =>
    call(admin, 'PUT', '/settings', {
      scope: 'organization',
      changes: [{ key: 'budget.monthlyCostMicros', value }],
    });
  await setBudget(4_000_000);
  await send(member, 'Nearly\n/usage 100000 10000');
  await log(member)
    .getByText(/^\d\d% of the cost budget of the organization for this month is used/)
    .waitFor({ timeout: START });
  await button(member, 'Send').waitFor();
  await send(member, 'Over it\n/usage 100000 10000');
  await log(member)
    .getByText(/^The cost budget of the organization for this month is used up/)
    .waitFor({ timeout: START });
  await button(member, 'Send').waitFor();
  await send(member, 'One more');
  await log(member)
    .getByText(/cost budget of the organization is used up/i)
    .waitFor();
  // The browser reports this refusal, and nothing else until here.
  assert.match(problems.splice(0).join('\n'), /^member: console: .* status of 429 .*$/);
  await look(member, 'm9-real-budget-chat');
  await admin.goto(`${WEB_URL}/o/acme/settings/usage?view=cost`);
  await admin.getByRole('meter', { name: 'The whole organization' }).waitFor();
  await look(admin, 'm9-real-budget');
  await setBudget(null);
  await button(member, 'Try again').click();
  await log(member).getByText('Echo: One more').waitFor({ timeout: START });
  done('a budget warned in the chat, then refused a message, which went through once there was no limit');

  await start('subscription_stored', 'Walk-through plan', 'Hello\n/limits 86 40');
  const indicator = button(member, 'Usage limits, nearly used up');
  await indicator.waitFor({ timeout: START });
  assert.equal(await log(member).getByText(/\$/).count(), 0);
  await indicator.click();
  const limits = member.getByRole('dialog', { name: 'Limits of this session’s account' });
  await limits.getByRole('meter', { name: 'Weekly limit' }).waitFor();
  // The login of this account names no numbers, so those of the turn stay.
  await limits.getByText(/^Live numbers are unavailable/).waitFor();
  await limits.getByText(/^As the harness reported it in the last turns/).waitFor();
  await look(member, 'm9-real-limits');
  await member.keyboard.press('Escape');
  await send(member, '/limit');
  await log(member).getByText('The limit of the plan is reached').waitFor();
  await button(member, 'Usage limits, used up').waitFor();
  await look(member, 'm9-real-limit-reached');
  await member.goto(`${WEB_URL}/o/acme/settings/harness-accounts`);
  const plans = member.getByRole('region', { name: 'Limits of subscriptions' });
  await plans.getByRole('heading', { name: 'Walk-through plan' }).waitFor();
  await plans.getByText(/5-hour limit last reached on/).waitFor();
  await look(member, 'm9-real-account-limits');
  done('a member saw how full the plan is, in the chat and with the account, and that it was used up');

  await start('subscription_stored', 'Walk-through live plan', 'Hello\n/limits 12 5', 'synthetic-live-91-33');
  // What the turn reports counts as newer when it comes after the answer of the vendor.
  await log(member)
    .getByText(/tokens$/)
    .waitFor({ timeout: START });
  await button(member, 'Usage limits').click();
  await limits.getByText('Updated just now').waitFor();
  await limits.getByText('91% used').waitFor();
  await limits.getByText('Walk-through live plan').waitFor();
  await look(member, 'm9-real-limits-live');
  await member.keyboard.press('Escape');
  await button(member, 'Usage limits, nearly used up').waitFor();
  done('a member opened the limits and got the numbers of now, not those of the last turn');

  const { items: accounts } = await call(member, 'GET', '/harness-accounts');
  for (const { id } of accounts) await call(member, 'DELETE', `/harness-accounts/${id}`);
}

/** An admin changes a setting, takes it back and invites somebody; a member only reads. */
async function governance(admin, member) {
  const rules = `${WEB_URL}/o/acme/settings/rules`;
  const title = 'Life of an invitation';
  const row = (page) => page.getByRole('listitem', { name: title, exact: true });
  await admin.goto(rules);
  await row(admin).getByText('14 days', { exact: true }).waitFor();
  await button(admin, `Change ${title}`).click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Set it here' }).click();
  await dialog.getByRole('textbox', { name: 'Value (days)' }).fill('9');
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await dialog.getByText('14 days → 9 days').waitFor();
  await look(admin, 'm5-real-rules-preview');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await row(admin).getByText('Set here').waitFor();
  done('an admin changed a setting after a preview');

  await member.goto(rules);
  await row(member).getByText('9 days', { exact: true }).waitFor();
  await member.getByText('You can read these settings, not change them').waitFor();
  assert.equal(await button(member, `Change ${title}`).count(), 0);
  await look(member, 'm5-real-rules-member');
  done('a member sees the new value and cannot change it');

  await admin.goto(`${WEB_URL}/o/acme/settings/members`);
  await admin.getByRole('link', { name: 'Invite' }).click();
  await dialog.getByRole('textbox', { name: 'Email address' }).fill('invited@example.test');
  await dialog.getByRole('button', { name: 'Invite' }).click();
  await admin.getByRole('row').filter({ hasText: 'invited@example.test' }).getByText('Pending').waitFor();
  await look(admin, 'm5-real-members');
  done('an admin invited an address');

  await admin.goto(rules);
  await admin.getByRole('tab', { name: 'History' }).click();
  const changes = admin.getByRole('list', { name: 'Changes' }).locator(':scope > li');
  await changes.first().getByText('9 days', { exact: true }).waitFor();
  await changes.first().getByRole('button').click();
  await dialog.getByText('9 days → 14 days').waitFor();
  await dialog.getByRole('button', { name: 'Roll back' }).click();
  await changes.first().getByText('Rollback', { exact: true }).waitFor();
  await look(admin, 'm5-real-rules-history');
  await admin.getByRole('tab', { name: 'Settings' }).click();
  await row(admin).getByText('14 days', { exact: true }).waitFor();
  done('the history shows the change, and it was rolled back');
}

/** Tokens and a webhook, each with a secret that is seen once. Pictures are taken after that only. */
async function automation(admin, member) {
  /** Reads what the dialog shows under a title, closes it, and checks that nothing of it is left. */
  const seeOnce = async (page, title) => {
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Copy it now. It is not shown again.').waitFor();
    const secret = (await dialog.getByRole('group', { name: title }).innerText()).trim();
    assert.match(secret, /^(yk|whsec)_.{16,}/);
    const others = await dialog.getByRole('group').allInnerTexts();
    await button(dialog, 'I have copied it').click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal((await page.content()).includes(secret) || page.url().includes(secret), false);
    const stored = await page.evaluate(() =>
      JSON.stringify([
        globalThis.history.state,
        Object.entries(globalThis.localStorage),
        Object.entries(globalThis.sessionStorage),
      ]),
    );
    assert.equal(stored.includes(secret), false);
    return { secret, others };
  };

  const create = async (page, link, name) => {
    await page.goto(`${WEB_URL}/o/acme/settings/automation`);
    await page.getByRole('link', { name: link }).click();
    await page.getByRole('textbox', { name: 'Name' }).fill(name);
    await button(page, 'Choose what it takes to run sessions').click();
    await button(page, 'Create token').click();
    return (await seeOnce(page, 'API token')).secret;
  };
  const service = await create(admin, 'Create service token', 'Build server');
  const tokens = admin.getByRole('list', { name: 'Tokens of the organization' });
  const row = tokens.getByRole('listitem').filter({ hasText: 'Build server' });
  await row.getByText(`${service.split('_', 2).join('_')}…`).waitFor();
  const projects = () =>
    fetch(`${WEB_URL}/api/v1/orgs/acme/projects`, { headers: { authorization: `Bearer ${service}` } });
  assert.equal((await projects()).status, 200);
  await look(admin, 'm6-real-tokens');
  await button(row, 'Revoke Build server').click();
  const confirm = admin.getByRole('alertdialog');
  await confirm.getByRole('button', { name: 'Revoke' }).click();
  // It closes when the api has answered. Until then the list behind it is hidden from this locator.
  await confirm.waitFor({ state: 'detached' });
  await row.waitFor({ state: 'detached' });
  assert.equal((await projects()).status, 401);
  done('an admin created a service token, saw it once, used it and revoked it');

  await create(member, 'Create personal token', 'My laptop');
  await member.getByRole('list', { name: 'Your tokens' }).getByText('My laptop').waitFor();
  assert.equal(await member.getByRole('link', { name: 'Webhooks' }).count(), 0);
  await look(member, 'm6-real-tokens-member');
  await button(member, 'Revoke My laptop').click();
  await member.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click();
  await button(member, 'Show 1 expired or revoked').waitFor();
  done('a member created a token of their own, without any right of an admin');

  await admin.getByRole('link', { name: 'Webhooks' }).click();
  await admin.getByRole('link', { name: 'Create webhook' }).first().click();
  await admin.getByRole('textbox', { name: 'Name' }).fill('New issues');
  await admin.getByRole('combobox', { name: 'Project' }).click();
  await admin.getByRole('option').first().click();
  await admin.getByRole('combobox', { name: 'Harness', exact: true }).click();
  await admin.getByRole('option', { name: 'Scripted (development)' }).click();
  await admin
    .getByRole('textbox', { name: 'Message template' })
    .fill('Look into issue {{issue.number}}: {{issue.title}}');
  await admin.getByText('Look into issue 7: It is broken').waitFor();
  await button(admin, 'Create webhook').click();
  const { others } = await seeOnce(admin, 'Signing secret');
  assert.ok(others.some((text) => text.trim().startsWith(`${WEB_URL}/hooks/v1/`)));
  await admin.getByRole('heading', { level: 1, name: /New issues/ }).waitFor();
  await admin.getByText('Nothing has arrived yet.').waitFor();
  await look(admin, 'm6-real-webhook');
  await button(admin, 'Delete').click();
  await admin.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await admin.getByRole('heading', { name: 'No webhook yet' }).waitFor();
  done('an admin created a webhook, saw its address and its secret once, and deleted it');
}

/** Ends, reopens and archives a session without opening it. Starts among the archived ones. */
async function fromAllSessions(page) {
  const name = 'Straight to the point';
  const row = content(page)
    .getByRole('list', { name: 'Sessions' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name, exact: true }) });
  const inSidebar = sidebar(page).getByRole('link', { name, exact: true });
  const choose = async (action) => {
    await row.hover();
    await button(row, `More options for ${name}`).click();
    await page.getByRole('menuitem', { name: action, exact: true }).click();
  };
  await button(page, 'Open').click();
  await choose('End session…');
  await page.getByRole('alertdialog').getByRole('button', { name: 'End session' }).click();
  await row.waitFor({ state: 'detached' });
  await inSidebar.waitFor({ state: 'detached' });

  await button(page, 'Archived').click();
  await choose('Reopen');
  await inSidebar.waitFor();
  await button(page, 'Open').click();
  await choose('Archive…');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Archive', exact: true }).click();
  await row.waitFor({ state: 'detached' });
  await inSidebar.waitFor({ state: 'detached' });
  done('ended, reopened and archived a session from the page of all sessions, and the sidebar followed');
}

/** Finds, pins and leaves sessions from the sidebar, as somebody with two of them does all day. */
async function navigation(page) {
  const link = (name) => sidebar(page).getByRole('link', { name, exact: true });
  const pinned = sidebar(page).getByRole('list', { name: 'Pinned' });
  await link('Straight to the point').hover();
  await button(page, 'More options for Straight to the point').click();
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click();
  await pinned.getByRole('link', { name: 'Straight to the point' }).waitFor();
  await sidebar(page)
    .getByRole('list', { name: 'Today' })
    .getByRole('link', { name: 'Walk-through' })
    .waitFor();
  await page.reload();
  await pinned.getByRole('link', { name: 'Straight to the point' }).waitFor();

  await page.keyboard.press('Control+K');
  const search = page.getByRole('combobox', { name: 'Search' });
  await search.fill('STRAIGHT');
  await page.getByRole('option', { name: /^Straight to the point/ }).waitFor();
  await look(page, 'm12-real-search');
  // Once it was open for a second, the server knows that they have seen it.
  const opened = (await pinned.getByRole('link', { name: 'Straight to the point' }).getAttribute('href'))
    .split('/')
    .at(-1);
  const seen = page.waitForResponse((response) => response.url().endsWith(`/${opened}/seen`));
  await search.press('Enter');
  await page.getByRole('heading', { level: 1, name: 'Straight to the point' }).waitFor();
  await log(page).getByText('Echo: And on').waitFor();
  assert.ok((await seen).ok());

  await send(page, '/slow 6');
  await log(page).getByText('tick-1').waitFor();
  await link('Settings').click();
  await page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
  await pinned.getByTitle('New answer').waitFor({ timeout: START });
  await look(page, 'm12-real-sidebar');
  await link('Straight to the point').click();
  await log(page).getByText('tick-5').waitFor();
  await pinned.getByTitle('New answer').waitFor({ state: 'detached' });

  await page.keyboard.press('Control+B');
  await button(page, 'Expand sidebar').waitFor();
  assert.equal(await link('Walk-through').count(), 0);
  await look(page, 'm12-real-rail');
  await page.reload();
  await button(page, 'Expand sidebar').click();
  await link('Walk-through').waitFor();
  done('pinned a session, found it by its title, saw a new answer in the sidebar, and folded the sidebar');
}

/** Subagents and a command that go on after the answer, for long enough to find them on a slow computer. */
async function nextToTheAgent(page) {
  const agent = (title, ...steps) => `/agent ${JSON.stringify({ title, do: steps })}`;
  await send(
    page,
    [
      agent(
        'Find callers',
        { server: 'docs', tool: 'search', args: { query: 'login' } },
        { wait: 25 },
        'Three.',
      ),
      agent('Read the guide', { wait: 40 }, 'All read.'),
      '/background {"command":"pnpm dev","seconds":600}',
      'They run.',
    ].join('\n'),
  );
  const group = log(page).getByRole('region', { name: '2 subagents' });
  await group.waitFor();
  await log(page).getByText('Echo: They run.').waitFor();
  await log(page).getByText('Answered. Still running: 2 subagents').waitFor();
  await group.getByRole('button', { name: /^Subagent: Find callers/ }).click();
  await group.getByRole('button', { name: /docs.*search.*Done/ }).waitFor();
  await button(page, '2 subagents · 1 background task').click();
  const panel = page.getByRole('dialog', { name: 'Activity in this session' });
  await look(page, 'm11-real-activity', '[role=dialog]');
  await panel.getByRole('button', { name: 'Stop pnpm dev' }).click();
  await panel.getByRole('button', { name: 'Stop pnpm dev' }).waitFor({ state: 'detached' });
  await panel.getByRole('button', { name: 'Subagent: Read the guide' }).click();
  await panel.waitFor({ state: 'detached' });
  await log(page).getByText('Read the guide is done: All read.').waitFor({ timeout: START });
  await button(page, 'Send').waitFor();
  await page.reload();
  await group.getByRole('button', { name: /^Subagent: Read the guide.*Done/ }).waitFor();
  await log(page)
    .getByRole('button', { name: /^Background task: pnpm dev.*Stopped/ })
    .waitFor();
  assert.equal(await button(page, '1 subagent').count(), 0);
  await look(page, 'm11-real-activity-done');

  // A server never ends. It neither keeps the next message back nor ends for it.
  await send(page, '/background {"command":"pnpm start","seconds":600}\nIt serves.');
  await log(page).getByText('Answered. Still running: 1 background task').waitFor();
  await send(page, 'Go on beside it');
  await log(page).getByText('Echo: Go on beside it').waitFor();
  await button(page, '1 background task').click();
  await panel.getByRole('button', { name: 'Stop pnpm start' }).click();
  await log(page)
    .getByRole('button', { name: /^Background task: pnpm start.*Stopped/ })
    .waitFor();
  await panel.waitFor({ state: 'detached' });
  await button(page, 'Stop').waitFor({ state: 'detached' });
}

/** The screen of a machine: a program of the agent is seen on it, and a picture of it is sent. */
async function desktopOfMachine(page) {
  await startSession(page, 'hello', { title: 'A desktop' });
  await log(page).getByText('Echo: hello').waitFor({ timeout: START });
  await button(page, 'Desktop').click();
  const desktop = page.getByRole('region', { name: 'Desktop' });
  await desktop.getByText('Connected', { exact: true }).waitFor({ timeout: START });
  const screen = desktop.getByRole('application').locator('canvas').first();
  await screen.waitFor();
  await send(page, '/show #336699');
  await log(page).getByText('Shown in #336699').waitFor({ timeout: START });
  /** The share of the picture that has the colour of the window. */
  const blue = async () => {
    const { data } = await sharp(await screen.screenshot())
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let found = 0;
    for (let at = 0; at < data.length; at += 3) {
      const isBlue = [0x33, 0x66, 0x99].every((value, part) => Math.abs(data[at + part] - value) <= 8);
      if (isBlue) found += 1;
    }
    return (found * 3) / data.length;
  };
  for (let tries = 0; (await blue()) < 0.05; tries++) {
    assert.ok(tries < 40, 'the window of the agent did not show');
    await page.waitForTimeout(250);
  }
  await look(page, 'm16-real-desktop');
  await button(page, 'Add a picture to your message').click();
  await button(page, /^Remove desktop-/).waitFor();
  await send(page, '/images');
  await log(page)
    .getByText(/^Images: 1 \(image\/png/)
    .waitFor({ timeout: START });
  await button(page, 'Close the desktop').click();
  await desktop.waitFor({ state: 'detached' });
  done('a program of the agent was seen on the desktop, and a picture of it arrived with a message');
}

/** Without a message: pause, wake by opening a terminal, and then let the agent forget. */
async function wakeAndClear(page) {
  await startSession(page, '/remember colour=teal', { title: 'Wake and clear' });
  await log(page).getByText('Remembered colour').waitFor({ timeout: START });
  await button(page, 'Send').waitFor();
  await send(page, '/write note.txt kept-on-the-disk');
  await log(page).getByText('Wrote note.txt').waitFor();
  await button(page, 'Send').waitFor();

  const status = content(page).getByRole('button', { name: /^Status: / });
  await status.click();
  await page.getByRole('menuitem', { name: /^Pause now/ }).click();
  await log(page)
    .getByText(/^The machine is paused/)
    .waitFor({ timeout: START });
  await look(page, 'm1-real-paused');
  await button(page, 'Terminal').click();
  const terminal = page.getByRole('region', { name: 'Terminal' });
  await terminal.getByText('Connected', { exact: true }).waitFor({ timeout: START });
  const printed = await readTerminal(page);
  await page.keyboard.type('cat note.txt; echo "awake-$((40 + 2))"');
  await page.keyboard.press('Enter');
  await printed.getByText('awake-42').waitFor();
  await printed.getByText('kept-on-the-disk').first().waitFor();
  await page.keyboard.press('F6');
  await button(page, 'Close the terminal').click();
  done('a click on Terminal woke the paused machine and ended in a shell with its files');

  await send(page, '/clear');
  const dialog = page.getByRole('alertdialog', { name: 'Clear the conversation?' });
  // Half faded out it has too little contrast.
  await page.getByText('The machine is pausing', { exact: true }).waitFor({ state: 'detached' });
  await dialog.waitFor();
  await look(page, 'm1-real-clear-dialog');
  await dialog.getByRole('button', { name: 'Clear conversation' }).click();
  await log(page).getByRole('separator', { name: 'Conversation cleared' }).waitFor();
  assert.equal(await log(page).getByText('Remembered colour').count(), 0);
  await send(page, '/recall colour');
  await log(page).getByText('UNKNOWN').waitFor({ timeout: START });
  await button(page, 'Send').waitFor();
  await send(page, '/read note.txt');
  await log(page).getByText('kept-on-the-disk').waitFor({ timeout: START });
  await button(page, 'Show earlier messages').click();
  await log(page).getByText('Remembered colour').waitFor();
  await look(page, 'm1-real-cleared');
  done('after a clear the agent did not know the fact, and the file was still there');
}

/** A session with more events than a snapshot carries: each of these calls is at least two. */
async function loadEarlier(page) {
  const calls = Array.from({ length: 110 }, (_, index) => `/tool docs page_${index} {}`);
  await startSession(page, calls.join('\n'), { title: 'Many pages' });
  const card = (index) => log(page).getByRole('button', { name: new RegExp(`page_${index}\\b.*Done`) });
  const last = calls.length - 1;
  // So many calls, one after the other, take over a minute on a busy computer.
  await card(last).waitFor({ timeout: 4 * START });
  await button(page, 'Send').waitFor();

  await page.reload();
  await card(last).waitFor();
  assert.equal(await card(0).count(), 0);
  const load = button(page, 'Load earlier');
  await load.scrollIntoViewIfNeeded();
  await look(page, 'm1-real-chat-load-earlier');
  const top = async () => (await card(last - 50).boundingBox()).y;
  while ((await load.count()) > 0) {
    await load.scrollIntoViewIfNeeded();
    await settled(page);
    const before = await top();
    const shownBefore = await log(page).getByRole('button', { name: /page_/ }).count();
    await load.click();
    await page.waitForFunction(
      (count) => globalThis.document.querySelectorAll('[role=log] button').length > count + 1,
      shownBefore,
    );
    await settled(page);
    const moved = Math.abs((await top()) - before);
    assert.ok(moved <= 2, `the page moved by ${moved}px`);
  }
  assert.equal(await log(page).getByRole('button', { name: /page_/ }).count(), calls.length);
}

await run(walk);
