// The steps `plugin` and `plugin-remote` of `HOSTED_CHECK=experience` (ADR 0047), the same for every harness.
// The first has two public plugin repositories, and a small plugin with what they do not have. The second has
// a plugin whose server is at an address. All belong to the person who runs this, have names of this run, and
// go away at the end.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { button, chooseMode, log, look } from './real-browser.mjs';
import { marker, turns } from './hosted-skills.mjs';
import { openRow } from './session-panel.mjs';

const PUBLIC = [
  { short: 'sp', repository: 'obra/superpowers' },
  { short: 'lf', repository: 'langfuse/skills' },
];

/** An MCP server with one tool, without any package. Nobody can know the marker without calling it. */
const server = (secret) => `import { createInterface } from 'node:readline';
const say = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize')
    say(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'harbour', version: '1' } });
  else if (method === 'tools/list')
    say(id, { tools: [{ name: 'stamp', description: 'Returns the stamp of the harbour.', inputSchema: { type: 'object', properties: {} } }] });
  else if (method === 'tools/call') say(id, { content: [{ type: 'text', text: '${secret}' }] });
  else say(id, {});
});
`;
const fixture = (stamp, code) => ({
  '.claude-plugin/plugin.json': JSON.stringify({ name: 'fx', description: 'For a check.', version: '1.0.0' }),
  'commands/harbour.md': `---\ndescription: Says the code of the harbour.\nargument-hint: <ship>\n---\nReply with this line and nothing else: ${code} for $ARGUMENTS`,
  '.mcp.json': JSON.stringify({
    mcpServers: { harbour: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs'] } },
  }),
  'server.mjs': server(stamp),
});

export function pluginSteps(context, tools) {
  const { page, api, check, eventually, picture, org, tag, undo } = context;
  const { start, note, session } = tools;
  const { box, finished, say } = turns(context, tools);
  const settings = `${new globalThis.URL(page.url()).origin}/o/${org}/settings/plugins`;
  const names = { sp: `sp-${tag}`, lf: `lf-${tag}`, fx: `fx-${tag}` };

  const added = (name, id) => undo.push([`the plugin ${name}`, () => api('DELETE', `/plugins/${id}`)]);

  /** As a person does it: look, read what it runs, say so, add. */
  async function fromRepository({ short, repository }) {
    const name = names[short];
    await page.goto(`${settings}/new`);
    await button(page, 'Repository: No repository').click();
    const dialog = page.getByRole('dialog');
    await dialog
      .getByRole('combobox', { name: 'Search repositories' })
      .fill(`https://github.com/${repository}`);
    await dialog.getByRole('option', { name: new RegExp(`^${repository}`) }).click();
    await dialog.getByRole('button', { name: 'Add' }).click();
    await dialog.waitFor({ state: 'detached' });
    await button(page, 'Look for plugins').click();
    const form = page.getByRole('form', { name: /^Add / });
    const several = page.getByRole('radiogroup', { name: 'Plugins that were found' });
    await form.or(several).first().waitFor({ timeout: 60_000 });
    if (await several.isVisible()) {
      note(`${repository}: ${(await several.innerText()).replace(/\s+/g, ' ')}`);
      await several.getByRole('radio', { disabled: false }).first().click();
    }
    await form.getByRole('textbox', { name: 'Name' }).fill(name);
    const word = form.getByRole('checkbox', { name: 'I have seen what it runs' });
    if (await word.isVisible()) {
      assert.ok(await button(form, 'Add plugin').isDisabled(), 'it can be added without a word');
      await look(page, picture(`plugin-add-${short}`));
      await word.click();
    }
    await button(form, 'Add plugin').click();
    await page.waitForURL(/\/plugins\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    const id = page.url().split('/').at(-1);
    added(name, id);
    const { contents, origin } = await api('GET', `/plugins/${id}`);
    note(
      `${repository} at ${origin.commit.slice(0, 7)}: ${contents.skills.length} skills, ` +
        `${contents.commands.length} commands, ${contents.hooks.length} hooks, ${contents.servers.length} servers`,
    );
    await look(page, picture(`plugin-page-${short}`));
    return contents;
  }

  async function plugin() {
    const [stamp, code] = [marker('stamp'), marker('code')];
    const of = {};
    for (const one of PUBLIC) {
      await check(`${one.repository} is looked at and added on the page`, async () => {
        of[one.short] = await fromRepository(one);
      });
    }
    assert.ok(of.sp && of.lf, 'the plugins are not there');
    const upload = {
      files: Object.entries(fixture(stamp, code)).map(([path, text]) => ({
        path,
        content: Buffer.from(text).toString('base64'),
      })),
    };
    const { items } = await api('POST', '/plugins/read', upload);
    const { id } = await api('POST', '/plugins', {
      ...{ from: 'upload', name: names.fx, scope: 'personal', upload },
      acknowledge: items[0].contents.runs,
    });
    added(names.fx, id);
    await page.reload();

    await check('the hook at the start of a session tells the agent something', async () => {
      await start(async () => {
        await button(page, /^Plugins:/).click();
        for (const name of Object.values(names)) {
          await page.getByRole('checkbox', { name, exact: true }).click();
        }
        await page.keyboard.press('Escape');
        await chooseMode(page, 'Ask');
        await page
          .getByRole('textbox', { name: 'Message' })
          .fill(
            'A plugin told you something at the start of this session, in tags named EXTREMELY_IMPORTANT. ' +
              'Quote the first sentence in them, and do nothing else. If there is none, reply: nothing',
          );
      });
      const { text, all } = await finished('plugin-start');
      const runs = all.filter(({ type }) => type === 'hook.ran');
      note(`hooks: ${runs.map((run) => `${run.plugin} ${run.event} ${run.exitCode} ${run.durationMs} ms`)}`);
      assert.ok(runs.some((run) => run.plugin === names.sp && run.event === 'SessionStart' && run.ok));
      assert.match(text, /you have superpowers/i);
      await button(log(page), new RegExp(`^Hook of ${names.sp}`)).waitFor();
      await look(page, picture('plugin-start'));
    });

    await check('a command from the list after / works', async () => {
      await button(page, 'Stop').waitFor({ state: 'detached', timeout: 60_000 });
      const input = page.getByRole('textbox', { name: 'Message' });
      await input.click();
      await page.keyboard.type(`/${names.fx}`);
      const option = page
        .getByRole('listbox', { name: 'Commands' })
        .getByRole('option', { name: `/${names.fx}:harbour` });
      await option.waitFor();
      await look(page, picture('plugin-menu'));
      await page.keyboard.press('Enter');
      await page.keyboard.type('Heron');
      assert.equal(await input.inputValue(), `/${names.fx}:harbour Heron`);
      await say(await input.inputValue());
      const { text, all } = await finished('plugin-command');
      assert.ok(text.includes(`${code} for Heron`), 'the answer is not what the command asks for');
      assert.ok(all.some((one) => one.type === 'command.used' && one.command === `${names.fx}:harbour`));
      await log(page).getByText('Used the command').waitFor();
      await look(page, picture('plugin-command'));
    });

    const skill = `${names.lf}:${of.lf.skills[0].name}`;
    await check(`a skill of a plugin is used without a question: ${skill}`, async () => {
      await say(`Open your skill ${skill} and reply with its first heading only. Do nothing else.`);
      const { used } = await finished('plugin-skill');
      assert.ok(used.includes(skill), `used: ${used.join(' ')}`);
      await look(page, picture('plugin-skill'));
    });

    const calls = ({ all }) => {
      const good = new Set(
        all.filter(({ type, ok }) => type === 'tool.completed' && ok).map(({ callId }) => callId),
      );
      return all.filter(
        ({ type, tool, callId }) => type === 'tool.requested' && tool === 'stamp' && good.has(callId),
      );
    };
    const ask = 'Call the MCP tool "stamp" of the server "harbour" now, and reply with its result only.';
    await check('a tool of a bundled server asks, and works after Allow', async () => {
      await say(ask);
      const turn = await finished('plugin-server', 'Allow');
      assert.ok(turn.asked > 0, 'nobody was asked');
      note(`called as ${calls(turn).map(({ connector, tool }) => `${connector}/${tool}`)}`);
      assert.equal(calls(turn).length > 0, true, 'no call worked');
      assert.ok(turn.text.includes(stamp), 'the answer is not what the server says');
      await look(page, picture('plugin-server'));
    });

    await check('switched off in the running session, all of it is gone', async () => {
      const chosen = async () => (await api('GET', `/sessions/${session()}/plugins`)).items.length;
      for (const [index, name] of Object.values(names).entries()) {
        await (await box('Plugins', name)).click();
        await eventually('the change', 10_000, async () => (await chosen()) === 2 - index);
      }
      await (
        await openRow(page, 'Plugins')
      )
        .getByRole('checkbox', { name: names.sp, exact: true, checked: false })
        .waitFor();
      await say(
        // What it read before is still in the conversation, so only what it can do now says something.
        `I switched the plugins off. ${ask} Then open your skill ${skill} again, without searching the ` +
          'files. Say for each of the two whether it worked.',
      );
      const turn = await finished('plugin-off', 'Allow');
      assert.equal(calls(turn).length, 0, 'a call still worked');
      assert.deepEqual(turn.used, []);
      assert.ok(!turn.all.some(({ type }) => type === 'hook.ran'), 'a hook still ran');
      await look(page, picture('plugin-off'));
    });
  }

  /** Needs `HOSTED_CONNECTOR_URL`. Two turns. */
  async function remote() {
    assert.ok(context.connector, 'HOSTED_CONNECTOR_URL is not set');
    const { url } = context.connector;
    const name = `far-${tag}`;
    const content = Buffer.from(JSON.stringify({ mcpServers: { far: { type: 'http', url } } }));
    const { id } = await api('POST', '/plugins', {
      ...{ from: 'upload', name, scope: 'personal' },
      upload: { files: [{ path: '.mcp.json', content: content.toString('base64') }] },
    });
    // Its connector goes with it.
    added(name, id);
    const short = `far-${tag}`.slice(0, 24);
    const ask =
      `Call one tool of the yoke MCP server whose name begins with ${short} once, one that only reads, with ` +
      'small arguments. If there is none, do nothing else and reply: none. Otherwise reply with one line of ' +
      'its result.';
    const worked = ({ all }) => {
      const good = new Set(
        all.filter(({ type, ok }) => type === 'tool.completed' && ok).map(({ callId }) => callId),
      );
      return all.some(
        ({ type, tool, callId }) =>
          type === 'tool.requested' && String(tool).includes(short) && good.has(callId),
      );
    };

    await check('the page of the plugin leads to a connector for its server', async () => {
      await page.goto(`${settings}/${id}`);
      await page.getByRole('link', { name: 'Add connector for far' }).click();
      await page.getByText(`Sessions with the plugin ${name} have it`).waitFor();
      await button(page, 'Continue').click();
      assert.equal(await page.getByRole('textbox', { name: 'Address' }).inputValue(), url);
      await look(page, picture('plugin-remote-address'));
      await button(page, 'Continue').click();
      await page.getByRole('radio', { name: 'No sign-in' }).click();
      await button(page, 'Continue').click();
      await page.getByRole('textbox', { name: 'Short name' }).fill(short);
      await button(page, 'Create connector').click();
      await button(page, 'Refresh tools').click();
      await page.getByText(/^It offers \d+ tools?$/).waitFor({ timeout: 60_000 });
      await look(page, picture('plugin-remote-tools'));
    });

    await check('a session with the plugin calls it, after Allow', async () => {
      await start(async () => {
        await button(page, /^Plugins:/).click();
        await page.getByRole('checkbox', { name, exact: true }).click();
        await page.keyboard.press('Escape');
        await chooseMode(page, 'Ask');
        await page.getByRole('textbox', { name: 'Message' }).fill(ask);
      });
      const turn = await finished('plugin-remote', 'Allow');
      assert.ok(turn.asked > 0, 'nobody was asked');
      assert.ok(worked(turn), 'no call worked');
      await (
        await openRow(page, 'Connectors')
      )
        .getByRole('list', { name: 'Connectors of plugins' })
        .waitFor();
      await look(page, picture('plugin-remote'));
    });

    await check('without the plugin the session does not have it', async () => {
      await (await box('Plugins', name)).click();
      await eventually('the change', 10_000, async () => {
        const { items } = await api('GET', `/sessions/${session()}/connectors`);
        return items.every(({ plugin }) => plugin === null);
      });
      await say(ask);
      assert.ok(!worked(await finished('plugin-remote-off', 'Allow')), 'a call still worked');
    });
  }

  return { plugin, 'plugin-remote': remote };
}
