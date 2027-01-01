// Steps of `HOSTED_CHECK=experience` for the desktop of a machine: it is installed when it is opened, the agent
// starts a browser on it, a person types there and shares the clipboard, a picture goes into the chat, and it is
// over when the access is taken away. Started by hosted-work.mjs. Colours carry what the page on the machine
// got, because nothing else can be read from a picture without guessing.
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { button, content, done, log, look, send } from './real-browser.mjs';

/** For the packages of the system and a browser, on a machine that has neither. */
const INSTALL = 400_000;
const TURN = 420_000;
const COLOURS = { opened: '#336699', typed: '#cc5500', pasted: '#118833' };
const PAGE = `<!doctype html><title>Desktop check</title>
<body style="margin:0;height:100vh;background:${COLOURS.opened}">
<input id="field" autofocus style="margin:20vh 10vw;width:70vw;font-size:40px">
<script>
document.onclick = () => field.focus();
field.oninput = () => {
  const colour = { 'typed here': '${COLOURS.typed}', 'from the browser': '${COLOURS.pasted}' }[field.value];
  if (colour) document.body.style.background = colour;
};
</script>`;
const FORM_URL = 'http://127.0.0.1:8124';
/** A page with a form, which writes down what it knows of itself, and the page that follows it. */
const FORM = `const { appendFileSync } = require('node:fs');
const { readdirSync, readFileSync } = require('node:fs');
const hex = (n) => ':' + n.toString(16).toUpperCase().padStart(4, '0');
const read = (file) => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
// Open connections to the port of the browser, and how many ports there are at all.
const attached = () => {
  const ports = new Set(readdirSync('/proc').map((pid) => /--remote-debugging-port=([0-9]+)/.exec(read('/proc/' + pid + '/cmdline'))?.[1]).filter(Boolean));
  const open = read('/proc/net/tcp').split('\\n').map((line) => line.trim().split(' '));
  return open.filter(([, here, , state]) => state === '01' && [...ports].some((port) => here.endsWith(hex(Number(port))))).length + ' p=' + ports.size;
};
const any = () => Math.random().toString(36).slice(2, 8);
const says = \`<script>const load=Math.random().toString(36).slice(2,8);document.onclick=()=>document.querySelector('input')?.focus();
const of=(n)=>(document.cookie.match(n+'=([a-z0-9]*)')||[])[1]||'';
setInterval(()=>fetch('/says',{method:'POST',body:'w='+navigator.webdriver+' l='+load+' t='+(document.querySelector('input')?.value??'')+' v='+of('visit')+' k='+of('kept')}),500)</script>\`;
require('node:http').createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => {
  if (q.url === '/says') { appendFileSync('/tmp/form-says', b + ' a=' + attached() + '\\n'); return r.end(); }
  const html = (colour, text, more) => { r.writeHead(200, { 'content-type': 'text/html', ...more }); r.end('<!doctype html><title>Form</title><body style="margin:0;height:100vh;background:' + colour + '">' + text + says); };
  if (q.url === '/form') return html('${COLOURS.opened}', '<form method=post action=/sent><input name=text autofocus></form>', { 'set-cookie': ['visit=' + any(), 'kept=' + any() + '; max-age=86400'] });
  if (q.url === '/sent') return html('${COLOURS.pasted}', '<h1>Welcome ' + new URLSearchParams(b).get('text').replace(/[^\\w-]/g, '') + '</h1>');
  html('#fff', '<h1>Look</h1>');
}); }).listen(8124, '127.0.0.1');`;

export function desktop(context, tools) {
  const { page, api, check, eventually, picture } = context;
  const { start, note, messages, lastTurn, session, openTerminal } = tools;
  const panel = page.getByRole('region', { name: 'Desktop' });
  const screen = panel.getByRole('application');
  const machine = async () => (await api('GET', `/sessions/${session()}`)).machine;
  const seconds = (since) => ((Date.now() - since) / 1000).toFixed(1);

  async function answered(turnId, what) {
    await eventually(`the end of the turn (${what})`, TURN, async () => {
      const { status } = await api('GET', `/sessions/${session()}/turns/${turnId}`);
      assert.ok(!/^(failed|interrupted)$/.test(status), `the turn (${what}) is ${status}`);
      return status === 'completed';
    });
    return (await messages())
      .filter((message) => message.turnId === turnId && message.role === 'assistant')
      .map(({ body }) => body)
      .join('\n');
  }

  /** The share of the picture that has a colour. */
  async function shareOf(colour) {
    const canvas = screen.locator('canvas').first();
    const { data } = await sharp(await canvas.screenshot())
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const wanted = [1, 3, 5].map((at) => Number.parseInt(colour.slice(at, at + 2), 16));
    let found = 0;
    for (let at = 0; at < data.length; at += 3) {
      if (wanted.every((value, part) => Math.abs(data[at + part] - value) <= 10)) found += 1;
    }
    return (found * 3) / data.length;
  }
  const shows = (colour, limit = 30_000) =>
    eventually(`the colour ${colour}`, limit, async () => (await shareOf(colour)) > 0.1);

  /** Opens the panel and waits for the first picture. Writes down every step that was shown, and when. */
  async function openPanel() {
    await button(page, 'Desktop').click();
    const since = Date.now();
    let before = '';
    await eventually('the first picture', INSTALL, async () => {
      const alert = panel.getByRole('alert');
      if (await alert.count()) throw new Error(`no desktop: ${await alert.innerText()}`);
      const waiting = (await panel.locator('.status-text').allInnerTexts()).join(' | ');
      if (waiting !== before) note(`${seconds(since)} s: ${waiting || 'no wait any more'}`);
      before = waiting;
      return (await button(panel, 'Add a picture to your message').isEnabled()) && waiting === '';
    });
    note(`first picture after ${seconds(since)} s`);
  }

  async function open() {
    page.on('response', (response) => {
      if (response.status() < 400) return;
      note(
        `refused: ${response.request().method()} ${new globalThis.URL(response.url()).pathname} ${response.status()}`,
      );
    });
    await check('the first turn is answered, on a machine without a desktop', async () => {
      await start(() => page.keyboard.type('Answer with the word ready only.'));
      await answered(await lastTurn(), 'ready');
    });
    await check('the desktop is installed when it is opened, and says so', async () => {
      await openPanel();
      await panel.getByText('Connected', { exact: true }).waitFor();
      await look(page, picture('desktop'));
      note(`distance: ${await panel.getByRole('button', { name: /^Distance: / }).innerText()}`);
    });
    await check('a browser that the agent starts is seen on it', async () => {
      await send(
        page,
        'Write exactly this to /tmp/desktop-check.html:\n```html\n' +
          `${PAGE}\n\`\`\`\nThen serve /tmp on port 8123 of 127.0.0.1 in the background, and open ` +
          'http://127.0.0.1:8123/desktop-check.html in the browser of this session with `agent-browser open`. Its ' +
          'first use can take some minutes. Do not install anything else. Answer with one short sentence.',
      );
      const since = Date.now();
      note(`the agent: ${(await answered(await lastTurn(), 'browser')).slice(0, 300)}`);
      await shows(COLOURS.opened, 90_000);
      note(`the page was seen ${seconds(since)} s after the message`);
      await look(page, picture('desktop-browser'));
    });
    await check('what is typed arrives in a field of the page', async () => {
      await screen.locator('canvas').first().click();
      // The field is in the upper half of the page.
      const { width, height } = await screen.locator('canvas').first().boundingBox();
      await screen
        .locator('canvas')
        .first()
        .click({ position: { x: width / 2, y: height * 0.25 } });
      // The window gets the keys only once the click has arrived there.
      await page.waitForTimeout(1_000);
      await page.keyboard.type('typed here', { delay: 40 });
      await shows(COLOURS.typed);
      await look(page, picture('desktop-typed'));
    });
    await check('the clipboard goes both ways', async () => {
      const origin = new globalThis.URL(page.url()).origin;
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      // Small letters, as a keyboard has them. A capital one is pressed with Shift on the machine.
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+c');
      const read = () => page.evaluate(() => globalThis.navigator.clipboard.readText());
      await eventually('the text from the machine', 15_000, async () => (await read()) === 'typed here');
      // As fast as it goes, and every letter in its place.
      const long = 'abcdefghijklmnopqrstuvwxyz0123456789'.repeat(2).slice(0, 60);
      await page.keyboard.press('Control+a');
      await page.keyboard.type(long);
      await page.waitForTimeout(1_500);
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+c');
      await eventually('all letters that were typed', 15_000, async () => {
        const text = await read();
        if (text !== 'typed here' && text !== long) note(`came back: ${text}`);
        return text === long;
      });
      await page.evaluate(() => globalThis.navigator.clipboard.writeText('from the browser'));
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Control+v');
      await shows(COLOURS.pasted);
    });
    await check('a picture of the desktop goes to the agent with the next message', async () => {
      await button(panel, 'Add a picture to your message').click();
      await button(page, /^Remove desktop-/).waitFor();
      await send(page, 'Is the background of the page on this picture red, green, blue or orange? One word.');
      const answer = await answered(await lastTurn(), 'picture');
      note(`the agent: ${answer}`);
      assert.match(answer.trim(), /^\W*green\W*$/i);
      await log(page).getByRole('img').last().waitFor();
      await look(page, picture('desktop-picture'));
    });
    await check('it opens at once the second time, with the programs still there', async () => {
      await button(panel, 'Close the desktop').click();
      await panel.waitFor({ state: 'detached' });
      await openPanel();
      await shows(COLOURS.pasted);
    });
  }

  /** After `desktop-open`, in the same session. */
  async function cutoff() {
    await check('the picture ends when the access is taken away', async () => {
      if ((await panel.count()) === 0) await openPanel();
      const access = `/sessions/${session()}/access`;
      const { grants } = await api('GET', access);
      const grant = grants.find(({ kind, endedAt }) => kind === 'desktop' && endedAt === null);
      assert.ok(grant, 'no access to a desktop is open');
      const since = Date.now();
      await api('DELETE', `${access}/${grant.id}`);
      await panel.getByRole('alert').getByText('The desktop was closed', { exact: true }).waitFor();
      note(`ended ${Date.now() - since} ms after it was taken away`);
      assert.equal(await screen.count(), 0, 'the picture is still there');
      await look(page, picture('desktop-ended'));
      assert.equal((await api('GET', `${access}/${grant.id}`)).endReason, 'ended_by_user');
    });
    await check('it can be opened again', async () => {
      await button(panel, 'Open again').click();
      await panel.getByText('Connected', { exact: true }).waitFor({ timeout: 60_000 });
      done('and is there again');
    });
  }

  /** What the agent ran, and the beginning of what came back. */
  async function noteTools(turnId) {
    const { items } = await api('GET', `/sessions/${session()}/timeline?limit=200`);
    for (const { event } of items.filter(({ event }) => event.turnId === turnId)) {
      if (event.type === 'turn.failed') note(`failed: ${event.error}`);
      if (event.type === 'tool.requested') {
        note(`ran ${event.tool}: ${JSON.stringify(event.arguments ?? null).slice(0, 300)}`);
      }
      if (event.type === 'tool.completed') {
        note(`  ok ${event.ok}: ${JSON.stringify(event.text ?? event.error ?? '').slice(0, 300)}`);
      }
    }
  }

  /** One turn. The message does not say how the browser is used. */
  async function browser() {
    await check('the agent finds the browser by itself, and asks for a person', async () => {
      const wish =
        'Open https://example.com in the browser of this session and tell me its title. Then you need me to ' +
        'type a code into that page: ask me for it, wait until I am done, and answer with the heading and the word finished.';
      await start(() => page.keyboard.type(wish));
      const since = Date.now();
      const turnId = await lastTurn();
      await eventually('the request of the agent', INSTALL, async () => {
        if ((await machine()).browser?.asked) return true;
        const { status } = await api('GET', `/sessions/${session()}/turns/${turnId}`);
        if (/^(completed|failed|interrupted)$/.test(status)) await noteTools(turnId);
        assert.doesNotMatch(status, /^(completed|failed|interrupted)$/, 'the turn ended without a request');
        return false;
      });
      note(`asked after ${seconds(since)} s: ${(await machine()).browser.asked.text}`);
      await log(page).getByText('The agent needs you in the browser').waitFor();
      await look(page, picture('browser-asked'));
      await button(page, 'Open desktop').click();
      await panel.getByText('Connected', { exact: true }).waitFor({ timeout: INSTALL });
      await button(panel, 'Take control').click();
      await eventually('the person to have it', 15_000, async () => {
        const { held, driving } = (await machine()).browser;
        return held && !driving;
      });
      await look(page, picture('browser-held'));
      await button(panel, 'Hand back').click();
      const answer = await answered(turnId, 'request');
      await noteTools(turnId);
      note(`the agent: ${answer.slice(-300)}`);
      assert.match(answer, /Example Domain/i);
      assert.match(answer, /finished/i);
    });
    await check(
      'the browser has its sandbox, and nothing of the agent is attached after the turn',
      async () => {
        const { printed, enter, close } = await openTerminal();
        await enter(
          `cat /run/yoke-desktop/browser; ps -eo args | grep -cE -- '--no-[s]andbox'; pgrep -fc '^[^ ]*/agent-browser'; echo "checked-$((40+2))"`,
        );
        await printed.getByText('checked-42').waitFor({ timeout: 30_000 });
        const lines = (await printed.innerText()).split('\n').map((line) => line.trim());
        const kind = lines.find((line) => /^ready (chromium|firefox) /.test(line));
        note(kind ?? 'the installer left no browser');
        assert.ok(kind);
        assert.deepEqual(lines.slice(lines.indexOf(kind) + 1, lines.indexOf(kind) + 3), ['0', '0']);
        await close();
      },
    );
    await check('links open from a terminal tab, and a waiting sign-in hears back', async () => {
      if ((await panel.count()) > 0) await button(panel, 'Close the desktop').click();
      const { printed, enter, close } = await openTerminal();
      const openedBy = async (command, site) => {
        const before = (await machine()).browser?.opened?.id;
        await enter(command);
        await eventually(`the page of ${command}`, 30_000, async () => {
          const { opened } = (await machine()).browser;
          return opened?.id !== before && opened?.site === site;
        });
      };
      await openedBy('xdg-open https://example.com/xdg', 'example.com');
      await openedBy('sensible-browser https://example.org/sensible', 'example.org');
      await openedBy('"$BROWSER" https://example.net/variable', 'example.net');
      await openedBy(
        'python3 -m webbrowser https://example.com/python || xdg-open https://example.com/python',
        'example.com',
      );
      // What a command line does for a sign-in: it prints a link, opens it and waits for the answer.
      const login =
        'node -e \'const s=require("http").createServer((q,r)=>{r.end();console.log("heard-"+(40+2));s.close();s.closeAllConnections()})' +
        '.listen(8765,"127.0.0.1",()=>require("child_process").spawn("xdg-open",["http://127.0.0.1:8765/callback"]))\'';
      await openedBy(
        `export PATH="$PATH:$(dirname "$(readlink -f /opt/yoke/desktop/node)")"; ${login}`,
        '127.0.0.1:8765',
      );
      await printed.getByText('heard-42').waitFor({ timeout: 30_000 });
      await close();
      await look(page, picture('browser-opened'));
    });
    await check('what the browser costs', async () => {
      const { printed, enter, close } = await openTerminal();
      await enter(
        `awk '/MemTotal|MemAvailable/ {print $1 int($2/1024)}' /proc/meminfo; grep -h Pss: $(ls -d /proc/[0-9]*/ | while read p; do grep -qaE 'chrom|firefox' $p/cmdline 2>/dev/null && echo $p/smaps_rollup; done) 2>/dev/null | awk '{s+=$2} END {print "browser-mb:" int(s/1024)}'`,
      );
      await printed
        .getByText(/browser-mb:\d+/)
        .last()
        .waitFor();
      note((await printed.innerText()).slice(-400));
      await close();
    });
  }

  /** After `desktop-browser`, in the same session (two turns). */
  async function compact() {
    await check('the harness still knows its own command, and the conversation after it', async () => {
      await send(page, '/compact');
      const turnId = await lastTurn();
      const since = Date.now();
      note(`/compact: ${JSON.stringify((await answered(turnId, '/compact')).slice(0, 300))}`);
      note(`took ${seconds(since)} s`);
      await noteTools(turnId);
      await send(page, 'Without any tools: which heading did the page in the browser have?');
      const answer = await answered(await lastTurn(), 'after /compact');
      note(`the agent: ${answer.slice(0, 200)}`);
      assert.match(answer, /Example Domain/i);
    });
  }

  async function paused() {
    const lines = log(page).getByText(/^The machine is paused/);
    // One of an earlier pause says nothing about this one.
    const before = await lines.count();
    await content(page)
      .getByRole('button', { name: /^Status: / })
      .click();
    await page.getByRole('menuitem', { name: /^Pause now/ }).click();
    await eventually('the machine to be paused', 120_000, async () => (await lines.count()) > before);
  }

  /** What a command of a terminal prints, up to a mark that only the shell can write. */
  async function terminalSays(command, limit = 60_000) {
    const { printed, close } = await openTerminal();
    // Pasted: letter by letter a program would take a minute.
    await page.evaluate((text) => {
      const { document, ClipboardEvent, DataTransfer } = globalThis;
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', text);
      const paste = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
      document.querySelector('.xterm-helper-textarea').dispatchEvent(paste);
    }, `clear; ${command}; echo "said-$((40+2))"`);
    await page.waitForTimeout(500);
    await page.keyboard.press('Enter');
    await printed.getByText('said-42').last().waitFor({ timeout: limit });
    const text = await printed.innerText();
    await close();
    return text;
  }
  const serveForm = () =>
    terminalSays(
      `echo ${globalThis.btoa(FORM)} | base64 -d >/tmp/form.js; export PATH="$PATH:$(dirname "$(readlink -f /opt/yoke/desktop/node)")"; ` +
        '(setsid node /tmp/form.js >/tmp/form.log 2>&1 </dev/null &); sleep 2',
    );
  /** What the page said of itself first or last, with that text in its field. Short, because a terminal breaks long lines. */
  const pageSaid = async (typed = '', which = 'tail') => {
    const text = await terminalSays(`grep -F 't=${typed} ' /tmp/form-says | ${which} -n 1`);
    const [, webdriver, load, field, visit, cookie, tools, ports] =
      /w=(\w+) l=(\w+) t=(\S*) v=(\w*) k=(\w*) a=(\d+) p=(\d+)/.exec(text) ??
      assert.fail(`the page did not say "${typed}": ${text}`);
    return {
      webdriver,
      load,
      typed: field,
      visit,
      kept: cookie,
      attached: Number(tools),
      ports: Number(ports),
    };
  };

  /** The agent fills in half a form, and a person the rest (one turn). Alone it begins a session. */
  async function form() {
    await check('a person finishes the form that the agent began, in the same page', async () => {
      if (!session()) {
        await start(() => page.keyboard.type('Answer with the word ready only.'));
        await answered(await lastTurn(), 'ready');
      }
      await serveForm();
      const before = (await machine()).browser?.asked?.id;
      await send(
        page,
        `Open ${FORM_URL}/form in the browser of this session. Type the one word "half" into its only field, and do not ` +
          'send the form. Then ask me with agent-browser ask-person to finish and send it, and answer with the heading of ' +
          'the page that is open then. Do not open any page yourself after that.',
      );
      const turnId = await lastTurn();
      await eventually('the request of the agent', INSTALL, async () => {
        const { asked } = (await machine()).browser ?? {};
        return asked && asked.id !== before;
      });
      if ((await panel.count()) === 0) await openPanel();
      const since = Date.now();
      await button(panel, 'Take control').click();
      await eventually('the person to have it', 15_000, async () => {
        const { held, driving } = (await machine()).browser;
        return held && !driving;
      });
      note(`the person has it after ${Date.now() - since} ms, as the api sees it`);
      const canvas = screen.locator('canvas').first();
      const { width, height } = await canvas.boundingBox();
      await canvas.click({ position: { x: width / 2, y: height * 0.6 } });
      await page.waitForTimeout(1_000);
      await page.keyboard.type('-done', { delay: 40 });
      await page.waitForTimeout(1_500);
      await look(page, picture('form-person'));
      await canvas.click({ position: { x: width / 2, y: height * 0.6 } });
      await page.waitForTimeout(500);
      await page.keyboard.press('Enter');
      await shows(COLOURS.pasted);
      await look(page, picture('form-sent'));
      // A large site, in a tab of its own, which the person closes again. Nobody signs in.
      await page.keyboard.press('Control+t');
      await page.waitForTimeout(1_500);
      await page.keyboard.type('https://accounts.google.com/', { delay: 30 });
      await page.keyboard.press('Enter');
      await page.waitForTimeout(12_000);
      await look(page, picture('form-large-site'));
      await page.keyboard.press('Control+w');
      await shows(COLOURS.pasted);
      await button(panel, 'Hand back').click();
      const answer = await answered(turnId, 'form');
      await noteTools(turnId);
      note(`the agent: ${answer.slice(-300)}`);
      assert.match(answer, /Welcome half-done/i);
      await button(panel, 'Close the desktop').click();
      const agents = await pageSaid('half', 'head');
      const persons = await pageSaid('half-done');
      note(`with the agent ${JSON.stringify(agents)}, with the person ${JSON.stringify(persons)}`);
      assert.equal(persons.load, agents.load, 'the page was loaded again');
      // The count must be able to see the tool, or 0 would mean nothing.
      assert.ok(agents.attached > 0 && persons.ports === 1, 'the count does not see the tool');
      assert.equal(persons.attached, 0, 'the tool of the agent was still attached');
    });
  }

  /** After `desktop-form`, in the same session: a sign-in over a pause. */
  async function kept() {
    await check('cookies come back after a pause', async () => {
      await terminalSays(`agent-browser open ${FORM_URL}/form >/dev/null`, 120_000);
      const before = await pageSaid();
      // As a person who pauses by hand some time after a sign-in.
      await page.waitForTimeout(35_000);
      if ((await panel.count()) > 0) await button(panel, 'Close the desktop').click();
      await paused();
      // Long enough for the connection from before the pause to be given up. `desktop-wake` does not wait.
      await page.waitForTimeout(45_000);
      await serveForm();
      await terminalSays(`agent-browser open ${FORM_URL}/look >/dev/null`, 120_000);
      const after = await pageSaid();
      note(`before the pause ${JSON.stringify(before)}, after it ${JSON.stringify(after)}`);
      assert.ok(before.kept && before.visit, 'there were no cookies');
      assert.equal(after.kept, before.kept, 'the cookie with a date is lost');
      assert.equal(after.visit, before.visit, 'the cookie until the browser is closed is lost');
    });
  }

  /** After another step, in the same session. Paused by hand, and woken by what somebody wants to open. */
  async function wake() {
    const is = (name) => async () => {
      const region = page.getByRole('region', { name });
      const since = Date.now();
      await button(page, name).click();
      // A tool that a command outside a turn has left attached is named instead.
      await region.getByText(/^(Connected|The agent uses the browser)$/).waitFor({ timeout: INSTALL });
      note(`${name}: connected ${seconds(since)} s after the click`);
      await look(page, picture(`woken-by-${name.toLowerCase()}`));
      await button(region, `Close the ${name.toLowerCase()}`).click();
      await region.waitFor({ state: 'detached' });
    };
    const { provider } = await api('GET', `/sessions/${session()}`);
    if (provider.kind === 'railway') {
      await check('a machine that cannot wake is not offered a pause', async () => {
        await content(page)
          .getByRole('button', { name: /^Status: / })
          .click();
        await page.getByRole('menu').waitFor();
        assert.equal(await page.getByRole('menuitem', { name: /^Pause now/ }).count(), 0);
        await page.keyboard.press('Escape');
      });
      return;
    }
    for (const name of ['Terminal', 'Desktop']) {
      await check(`a click on ${name} wakes the paused machine`, async () => {
        await paused();
        await is(name)();
      });
    }
  }

  /** One turn with the browser, and what it takes meanwhile. Alone it begins a session. */
  async function memory() {
    await check('the memory of the harness and the browser at work', async () => {
      if (!session()) {
        await start(() => page.keyboard.type('Answer with the word ready only.'));
        await answered(await lastTurn(), 'ready');
      }
      const sampler = `pss() { s=0; for p in /proc/[0-9]*; do tr '\\0' ' ' <$p/cmdline 2>/dev/null | grep -qE "$1" && s=$((s+$(awk '/^Pss:/ {print $2}' $p/smaps_rollup 2>/dev/null || echo 0)+0)); done; echo $((s/1024)); }
while sleep 2; do echo "$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo) $(pss 'desktop/firefox|^firefox|/chrom(e|ium)') $(pss '^[^ ]*(harness/|claude|codex|agy)')"; done`;
      const shell = await openTerminal();
      await shell.enter(
        `echo ${globalThis.btoa(sampler)} | base64 -d >/tmp/sampler; setsid sh /tmp/sampler >/tmp/samples 2>/dev/null & sleep 5; echo "sampling-$((40+2))"`,
      );
      await shell.printed.getByText('sampling-42').waitFor({ timeout: 60_000 });
      await shell.close();
      await send(
        page,
        'In the browser of this session open https://en.wikipedia.org/wiki/Main_Page, https://github.com/mozilla and ' +
          'https://news.ycombinator.com, each in a tab of its own, and give one heading of each. Leave the tabs open.',
      );
      const turnId = await lastTurn();
      note(`the agent: ${(await answered(turnId, 'three sites')).slice(0, 300)}`);
      await noteTools(turnId);
      const { printed, enter, close } = await openTerminal();
      await enter(
        `pkill -f /tmp/sampler; clear; echo "least available, browser, harness in MB: $(sort -n /tmp/samples | head -1)"; echo "most of the harness: $(sort -nk3 /tmp/samples | tail -1)"; echo "most of the browser: $(sort -nk2 /tmp/samples | tail -1)"; grep -h oom_kill /proc/vmstat; echo "sampled-$((40+2))"`,
      );
      await printed.getByText('sampled-42').waitFor({ timeout: 30_000 });
      note((await printed.innerText()).slice(-500));
      await close();
    });
  }

  return { open, cutoff, openPanel, browser, compact, wake, memory, form, kept };
}
