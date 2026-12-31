// Steps of `HOSTED_CHECK=experience` for previews of files, with a real harness, a real machine and the real
// certificate of the previews, and for the tools that Claude Code is offered.
import assert from 'node:assert/strict';
import { button, log, look } from './real-browser.mjs';
import { sessionPanel } from './session-panel.mjs';

const START = 90_000;
const PAGE = [
  '<!doctype html><html lang="en"><meta charset="utf-8"><title>Check</title>',
  '<link rel="stylesheet" href="look.css"><h1>Made on a machine</h1>',
  '<p id="said">nothing yet</p><script src="act.js"></script></html>',
].join('');
/** VP9, because the browser of the tests has no H.264. */
const FILM =
  '-f lavfi -i testsrc=size=320x240:rate=10:duration=30 -c:v libvpx-vp9 -b:v 200k -movflags +faststart';
const WORK = [
  'Do exactly this with your command tool, in the folder that $YOKE_OUTPUTS names, then reply "done" only.',
  `1. Write page.html with exactly this one line: ${PAGE}`,
  '2. Write look.css with exactly: h1 { color: rgb(1, 2, 3) }',
  "3. Write act.js with exactly: document.getElementById('said').textContent = 'the script ran';",
  '4. Write rows.csv with the lines "name,count", "heron,3" and "maple,5".',
  '5. Write tree.json with: {"report":{"title":"Heron","parts":[1,2,3]}}',
  `6. Make film.mp4: ffmpeg -y ${FILM} "$YOKE_OUTPUTS/film.mp4". If there is no ffmpeg, first run`,
  'npm install --prefix /tmp/ff ffmpeg-static and use /tmp/ff/node_modules/ffmpeg-static/ffmpeg instead.',
].join(' ');

export function previewSteps(context, tools) {
  const { page, api, check, picture, tag, end } = context;
  const { start, note, ended, lastTurn, session, openTerminal } = tools;
  const panel = () => sessionPanel(page);
  const outputs = async () => (await api('GET', `/sessions/${session()}/outputs`)).artifacts;
  const open = async (search) => {
    const url = new globalThis.URL(page.url());
    await page.goto(`${url.origin}${url.pathname}?${new globalThis.URLSearchParams(search)}`);
    await panel().waitFor();
  };

  async function worked() {
    if (session() !== undefined) return;
    await start(async () => {
      await page.getByRole('textbox', { name: 'Message' }).focus();
      await page.keyboard.insertText(`pa ${tag}: ${WORK}`);
    });
    await ended(await lastTurn(), 'that writes the files');
  }

  const readPage = async (seen) => {
    await seen.getByText('the script ran', { exact: true }).waitFor({ timeout: START });
    const colour = await seen
      .getByRole('heading', { name: 'Made on a machine' })
      .evaluate((heading) => globalThis.getComputedStyle(heading).color);
    assert.equal(colour, 'rgb(1, 2, 3)');
  };

  async function showPage(name) {
    await readPage(panel().frameLocator('iframe[title^="Preview of"]'));
    await look(page, picture(`preview-page-${name}`));
    await button(panel(), 'Source').click();
    await panel().getByText('<h1>Made on a machine</h1>').first().waitFor();
    await button(panel(), 'Preview').click();
    await button(panel(), 'Full screen').click();
    const full = page.getByRole('dialog', { name: /page\.html$/ });
    await readPage(full.frameLocator('iframe'));
    await button(full, 'Close').click();
    await full.waitFor({ state: 'hidden' });
    const since = Date.now();
    const [tab] = await Promise.all([
      page.context().waitForEvent('page'),
      panel().getByRole('link', { name: 'Open in a new tab' }).click(),
    ]);
    await readPage(tab);
    assert.match(new globalThis.URL(tab.url()).hostname, /^previews\./);
    note(`a tab of its own after ${Date.now() - since} ms`);
    await tab.close();
  }

  async function showFilm(name) {
    const parts = [];
    const listen = (response) => {
      const range = response.headers()['content-range'];
      if (range) parts.push(`${response.status()} ${range}`);
    };
    page.on('response', listen);
    await page.reload();
    const film = panel().getByLabel(/^Preview of .*film\.mp4$/);
    await film.waitFor({ timeout: START });
    const seen = await film.evaluate(async (video) => {
      const once = (what) =>
        new Promise((resolve, reject) => {
          video.addEventListener(what, resolve, { once: true });
          video.addEventListener('error', () => reject(new Error(video.error?.message)), { once: true });
        });
      if (video.readyState < 1) await once('loadedmetadata');
      const sought = once('seeked');
      video.currentTime = 25;
      await sought;
      return { at: video.currentTime, long: video.duration, width: video.videoWidth };
    });
    page.off('response', listen);
    note(`film: ${JSON.stringify(seen)}, answers: ${parts.join('; ')}`);
    assert.equal(Math.round(seen.at), 25);
    assert.equal(Math.round(seen.long), 30);
    assert.ok(parts.some((part) => part.startsWith('206 ')));
    await look(page, picture(`preview-film-${name}`));
  }

  async function showRest(show) {
    await show('rows.csv');
    await panel().getByRole('cell', { name: 'maple' }).waitFor({ timeout: START });
    await show('tree.json');
    // Among the files of a project it is first shown as it is written.
    const [text, tree] = [panel().getByText('"Heron"').first(), button(panel(), /report/)];
    const other = button(panel(), /^(Preview|Source)$/);
    await other.waitFor({ timeout: START });
    for (let round = 0; round < 2; round += 1) {
      const showsText = (await other.innerText()).trim() === 'Preview';
      await (showsText ? text : tree).waitFor({ timeout: START });
      await other.click();
    }
  }

  const view = async () => {
    const paths = {};
    const ids = {};
    await check('the agent wrote a page, a film, a table and a tree, and they are kept', async () => {
      await worked();
      for (const { id, path, bytes, mediaType } of await outputs()) {
        const name = path.split('/').at(-1);
        [paths[name], ids[name]] = [path, id];
        note(`${path}: ${bytes} bytes, ${mediaType}`);
      }
      for (const name of ['page.html', 'look.css', 'act.js', 'rows.csv', 'tree.json', 'film.mp4'])
        assert.ok(ids[name], `${name} is not among the outputs`);
    });
    const inFiles = (name) => open({ view: 'files', path: paths[name] });
    const inOutputs = (name) => open({ view: 'outputs', artifact: ids[name] });
    const all = async (where, show) => {
      await check(`${where}: the page, its source, the whole screen and a tab`, async () => {
        await show('page.html');
        await showPage(where);
      });
      await check(`${where}: the film plays from its middle`, async () => {
        await show('film.mp4');
        await showFilm(where);
      });
      await check(`${where}: the table and the tree`, () => showRest(show));
    };
    await all('files', inFiles);
    await all('outputs', inOutputs);
    await check('the session is over and its machine is gone', () => end(session()));
    await all('outputs-after-the-end', inOutputs);
    // Nothing of a run stays.
    await check('the outputs are deleted', async () => {
      for (const { id } of await outputs()) await api('DELETE', `/sessions/${session()}/artifacts/${id}`);
      assert.deepEqual(await outputs(), []);
      await log(page).waitFor();
    });
  };

  /**
   * Which tools Claude Code offers in a session that the platform started with its own flags and login: by
   * the record that the CLI keeps in the home of the session, and as the model names them. Changes nothing.
   */
  const offered = () =>
    check('the tools that Claude Code offers are written down', async () => {
      await start(async () => {
        await page.getByRole('textbox', { name: 'Message' }).focus();
        await page.keyboard.insertText(
          `pa ${tag}: without calling any, write the exact name of every tool that you have, also of those ` +
            'that have to be loaded first, one after the other with a space between them, and nothing else.',
        );
      });
      const { answers } = await ended(await lastTurn(), 'that names the tools');
      note(`named: ${answers.join(' ')}`);
      const shell = await openTerminal();
      const script = [
        'const fs = require("fs"); const kinds = {}; const names = new Set(); let found = 0;',
        'for (const f of process.argv.slice(1)) for (const l of fs.readFileSync(f, "utf8").split("\\n")) {',
        'let m; try { m = JSON.parse(l) } catch { continue }',
        'const a = m.attachment; const k = [m.type, m.subtype, a && a.type].filter(Boolean).join("/");',
        'kinds[k] = (kinds[k] || 0) + 1;',
        'for (const n of (a && a.addedNames) || []) names.add(n);',
        'if (/claude-artifacts|"Artifact"/.test(l)) found++ }',
        'console.log(JSON.stringify(kinds)); console.log("deferred=" + [...names].join(" "));',
        'console.log("artifact lines=" + found)',
      ].join(' ');
      await shell.enter(
        `clear; node -e '${script}' $(find / -path '*/projects/*' -name '*.jsonl' 2>/dev/null); echo "read=$?"`,
      );
      await shell.printed.getByText(/^read=\d/).waitFor({ timeout: START });
      note((await shell.printed.innerText()).replace(/\n\s*(?=\n)/g, ''));
      await shell.close();
    });

  return { view, offered };
}
