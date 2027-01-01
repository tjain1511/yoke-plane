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

export function desktop(context, tools) {
  const { page, api, check, eventually, picture } = context;
  const { start, note, messages, lastTurn, session, openTerminal } = tools;
  const panel = page.getByRole('region', { name: 'Desktop' });
  const screen = panel.getByRole('application');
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
    const machine = async () => (await api('GET', `/sessions/${session()}`)).machine;
    await check('the agent finds the browser by itself, and asks for a person', async () => {
      const wish =
        'Open https://example.com in the browser of this session and tell me its heading. Then you need me to ' +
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
      await button(panel, 'Close the desktop').click();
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

  /** After another step, in the same session. Paused by hand, and woken by what somebody wants to open. */
  async function wake() {
    const paused = async () => {
      await content(page)
        .getByRole('button', { name: /^Status: / })
        .click();
      await page.getByRole('menuitem', { name: /^Pause now/ }).click();
      await log(page)
        .getByText(/^The machine is paused/)
        .last()
        .waitFor({ timeout: 120_000 });
    };
    const is = (name) => async () => {
      const region = page.getByRole('region', { name });
      const since = Date.now();
      await button(page, name).click();
      await region.getByText('Connected', { exact: true }).waitFor({ timeout: INSTALL });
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

  return { open, cutoff, openPanel, browser, compact, wake, memory };
}
