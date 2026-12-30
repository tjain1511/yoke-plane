// Steps of `HOSTED_CHECK=experience` for the desktop of a machine: it is installed when it is opened, the agent
// starts a browser on it, a person types there and shares the clipboard, a picture goes into the chat, and it is
// over when the access is taken away. Started by hosted-work.mjs. Colours carry what the page on the machine
// got, because nothing else can be read from a picture without guessing.
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { button, done, log, look, send } from './real-browser.mjs';

/** For the packages of the system and a browser, on a machine that has neither. */
const INSTALL = 400_000;
const TURN = 420_000;
const COLOURS = { opened: '#336699', typed: '#cc5500', pasted: '#118833' };
const PAGE = `<!doctype html><title>Desktop check</title>
<body style="margin:0;height:100vh;background:${COLOURS.opened}">
<input id="field" autofocus style="margin:20vh 10vw;width:70vw;font-size:40px">
<script>
field.oninput = () => {
  const colour = { 'typed here': '${COLOURS.typed}', 'from the browser': '${COLOURS.pasted}' }[field.value];
  if (colour) document.body.style.background = colour;
};
</script>`;

export function desktop(context, tools) {
  const { page, api, check, eventually, picture } = context;
  const { start, note, messages, lastTurn, session } = tools;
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
      note(`distance: ${await panel.getByTitle(/^A key or a click/).innerText()}`);
    });
    await check('a browser that the agent starts is seen on it', async () => {
      await send(
        page,
        'Write exactly this to /tmp/desktop-check.html:\n```html\n' +
          `${PAGE}\n\`\`\`\nThen open it in Firefox on the display of this machine (DISPLAY is set), in kiosk mode and in the ` +
          'background: `nohup firefox --kiosk file:///tmp/desktop-check.html >/tmp/firefox.log 2>&1 &`. If there is ' +
          'no firefox yet, wait up to two minutes for it. Do not install anything. Answer with one short sentence.',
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

  return { open, cutoff, openPanel };
}
