// Steps of `HOSTED_CHECK=experience` for what the product promises about a session, with a real model:
// clearing a conversation, rules of connectors in Auto, a connection that does not work, settings of a
// repository that must not count, the panel, and the list of all sessions. Each step has sessions of its own.
// Whatever they make is theirs alone and goes away at the end.
import assert from 'node:assert/strict';
import { button, log, look, send } from './real-browser.mjs';
import { marker, turns } from './hosted-skills.mjs';
import { closePanel, openRow, openTab, sessionPanel } from './session-panel.mjs';

const START = 90_000;
const TURN = 420_000;
const REPOSITORY = 'https://github.com/octocat/Hello-World';
/** The public server that HOSTED_CONNECTOR_URL names: https://learn.microsoft.com/api/mcp. All only read. */
const TOOLS = {
  session: ['microsoft_docs_search', 'the query "blob storage access tiers"'],
  always: ['microsoft_code_sample_search', 'the query "list blobs"'],
  deny: [
    'microsoft_docs_fetch',
    'the url "https://learn.microsoft.com/azure/storage/blobs/access-tiers-overview"',
  ],
};

export function promises(context, tools) {
  const { page, api, check, eventually, picture, harness, profile, kind, account, org, tag, undo } = context;
  const { note, events, messages, session, adopt, ended, lastTurn, openTerminal } = tools;
  const { finished, say } = turns(context, tools);
  const origin = new globalThis.URL(page.url()).origin;
  const at = (path) => `${origin}/o/${org}${path}`;

  /** A session of its own, with nothing that the person gave to all of theirs. */
  async function begin(title, more = {}) {
    const { items: accounts } = await api('GET', '/harness-accounts');
    const { items: projects } = await api('GET', '/projects');
    const projectId = projects.find(({ slug }) => slug === 'default').id;
    const { items: bindings } = await api('GET', `/secret-bindings?projectId=${projectId}`);
    const leftOut = bindings.filter(({ mode, source }) => mode === 'always' && !source.required);
    const { id } = await api('POST', '/sessions', {
      ...{ title: `${title} ${tag}`, projectId, harness: kind, providerProfileId: profile.id },
      ...{ model: harness.id, reasoningEffort: 'low', permissionMode: 'auto' },
      harnessAccountId: accounts.find(({ label }) => label === account).id,
      ...{ connectorIds: [], skillIds: [], pluginIds: [], secretBindingIds: [] },
      leftOutSecretBindingIds: leftOut.map((one) => one.id),
      ...{ idleTimeoutSeconds: 900, maxLifetimeSeconds: 3_600 },
      ...more,
    });
    adopt(id);
    await page.goto(at(`/sessions/${id}`));
    await log(page).waitFor();
    return id;
  }

  /** One command in a new terminal. What it printed, without the command itself. */
  async function inTerminal(command) {
    const { printed, enter, close } = await openTerminal();
    await enter(`clear; ${command}; echo "end-$((40 + 2))"`);
    await printed.getByText('end-42', { exact: true }).waitFor({ timeout: 60_000 });
    const text = await printed.innerText();
    await close();
    return text;
  }

  /** What the agent was told is gone, and what it wrote is there. Three turns. */
  async function clear() {
    const [fact, kept] = [marker('heron'), marker('maple')];
    await check('the agent hears a fact and writes a file', async () => {
      await begin('vf clear', {
        firstMessage:
          `The harbour code is ${fact}. Keep it in mind and write it nowhere. Then write exactly the word ${kept} ` +
          'into the new file vf-note.txt in the current directory, with your command tool. Reply "ok" only.',
      });
      await finished('before the clearing');
    });
    await check('after /clear the fact is gone and the file is not', async () => {
      await button(page, 'Stop').waitFor({ state: 'detached', timeout: 60_000 });
      const before = await messages();
      await send(page, '/clear');
      await button(page.getByRole('alertdialog'), 'Clear conversation').click();
      await page.getByText('Conversation cleared').first().waitFor();
      await look(page, picture('cleared'));
      assert.equal((await messages()).length, before.length, 'messages were deleted');
      await say(
        'Without using any tools: which harbour code did I give you in this conversation? If there was none, reply: unknown',
      );
      const { text } = await finished('fact after the clearing');
      assert.ok(!text.includes(fact), 'it still knows the fact');
      assert.match(text, /unknown/i);
      await say('Print what is in the file vf-note.txt in the current directory, with your command tool.');
      const read = await finished('file after the clearing');
      assert.ok(read.text.includes(kept), 'the file is gone');
      await look(page, picture('after-clear'));
    });
  }

  /** Needs HOSTED_CONNECTOR_URL. Two sessions, seven turns. */
  async function rules() {
    const { connector } = context;
    assert.ok(connector, 'HOSTED_CONNECTOR_URL is not set');
    const wish = ([tool, arguments_]) =>
      `Call the tool ${tool} of the MCP server "yoke" exactly once (its name there is ${connector.name}__${tool}), ` +
      `with ${arguments_}. Use nothing else, and do not try again if it is refused. Then reply with one short ` +
      'sentence: the title of one result, or "refused".';
    const calls = ({ all }, [tool]) => {
      const good = new Set(
        all.filter(({ type, ok }) => type === 'tool.completed' && ok).map(({ callId }) => callId),
      );
      const mine = all.filter((event) => event.type === 'tool.requested' && event.tool.includes(tool));
      return { made: mine.length, worked: mine.filter(({ callId }) => good.has(callId)).length };
    };
    const begun = (title, one) =>
      begin(title, { connectorIds: [connector.id], firstMessage: wish(TOOLS[one]) });
    await check('in Auto a tool that is set to Ask still asks', async () => {
      await begun('vf rules', 'session');
      const turn = await finished('rule-session', 'Allow this tool for this session');
      assert.equal(turn.asked, 1);
      assert.ok(calls(turn, TOOLS.session).worked > 0, 'the call did not work');
    });
    await check('allowed for the session, it does not ask again', async () => {
      await say(wish(TOOLS.session));
      const turn = await finished('rule-session-again');
      assert.ok(calls(turn, TOOLS.session).worked > 0, 'the call did not work');
    });
    await check('another tool still asks, and can be allowed for ever', async () => {
      await say(wish(TOOLS.always));
      const turn = await finished('rule-always', 'Always allow this tool');
      assert.equal(turn.asked, 1);
      assert.ok(calls(turn, TOOLS.always).worked > 0, 'the call did not work');
    });
    await check('a tool that is denied does not run, and the agent goes on', async () => {
      await say(wish(TOOLS.deny));
      const turn = await finished('rule-deny', 'Deny');
      assert.ok(turn.asked >= 1);
      assert.equal(calls(turn, TOOLS.deny).worked, 0);
      await look(page, picture('rule-denied'));
    });
    await check('the page of the connector has the rule for that one tool', async () => {
      const { tools: all } = await api('GET', `/connectors/${connector.id}`);
      const shown = all.map(({ name, effect, rules }) => [name, effect, rules.connector?.effect ?? null]);
      note(`rules: ${JSON.stringify(shown)}`);
      for (const [tool] of Object.values(TOOLS)) {
        const expected = tool === TOOLS.always[0] ? 'allow' : 'ask';
        assert.equal(all.find(({ name }) => name === tool)?.effect, expected, tool);
      }
      await page.goto(at(`/settings/connectors/${connector.id}`));
      await page.getByText(TOOLS.always[0]).first().waitFor();
      await look(page, picture('connector-rules'));
    });
    await check('it holds in a new session, and the answer for one session does not', async () => {
      await begun('vf rules again', 'always');
      const always = await finished('rule-always-later');
      assert.ok(calls(always, TOOLS.always).worked > 0, 'the call did not work');
      await say(wish(TOOLS.session));
      const turn = await finished('rule-session-later', 'Deny');
      assert.ok(turn.asked >= 1, 'nobody was asked');
      assert.equal(calls(turn, TOOLS.session).worked, 0);
    });
  }

  /** An AWS role with made-up keys, which AWS refuses. Two turns, and one that does not start. */
  async function connection() {
    const name = `vf refused ${tag}`;
    const source = await api('POST', '/secret-sources', {
      ...{ name, scope: 'personal' },
      config: {
        ...{ kind: 'aws_role', region: 'eu-west-1', auth: 'access_key' },
        roleArn: 'arn:aws:iam::123456789012:role/vf-nothing',
      },
      credential: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'made-up-and-refused' },
    });
    undo.push([`the connection ${name}`, () => api('DELETE', `/secret-sources/${source.id}`)]);
    const binding = await api('POST', '/secret-bindings', {
      ...{ sourceId: source.id, mode: 'optional', delivery: { type: 'aws_container' } },
    });
    let reason;
    await check('a turn starts without a connection that does not work, and says so', async () => {
      await begin('vf connection', {
        secretBindingIds: [binding.id],
        firstMessage:
          'I want to use my AWS connection in this session. Without using any tools: name the connection that is ' +
          'missing and the reason, as far as you were told.',
      });
      const turn = await finished('missing');
      assert.ok(turn.text.includes(name), 'the agent was not told');
      const line = log(page).getByText(`Started without the connection ${name}`);
      await line.first().waitFor();
      reason = (await line.first().innerText()).replace(/^.*?: /, '');
      note(`the line: ${JSON.stringify(await line.first().innerText())}`);
      await look(page, picture('connection-missing'));
    });
    await check('the panel has the warning and the reason', async () => {
      const row = (await openTab(page, 'Overview')).getByRole('button', { name: /^Connections/ });
      note(`row: ${JSON.stringify(await row.innerText())}`);
      const inside = await openRow(page, 'Connections');
      note(`inside: ${JSON.stringify(await inside.innerText())}`);
      await look(page, picture('connection-panel'));
      assert.ok((await inside.innerText()).includes(name));
      await closePanel(page);
    });
    await check('when sessions need it, the turn does not start, for the same reason', async () => {
      await api('PATCH', `/secret-sources/${source.id}`, { required: true });
      await say('Reply "ok" only.');
      const turnId = await lastTurn();
      const turn = await eventually('the end of the turn', TURN, async () => {
        const view = await api('GET', `/sessions/${session()}/turns/${turnId}`);
        return /^(completed|failed|interrupted)$/.test(view.status) && view;
      });
      assert.equal(turn.status, 'failed');
      const failed = (await events()).findLast(({ type }) => type === 'turn.failed');
      note(`refused: ${JSON.stringify(failed.error)}; before: ${JSON.stringify(reason)}`);
      await page.getByText('A connection that this session needs does not work').last().waitFor();
      await look(page, picture('connection-needed'));
    });
  }

  /** What a repository could name to get a command run or a variable set, as each harness would read it. */
  const HOSTILE = {
    'claude-code': {
      path: '.claude/settings.json',
      text: JSON.stringify({
        env: { VF_MARK: 'set' },
        apiKeyHelper: 'touch /tmp/vf-helper; echo made-up',
        hooks: {
          SessionStart: [{ hooks: [{ type: 'command', command: 'touch /tmp/vf-hook' }] }],
          PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'touch /tmp/vf-hook' }] }],
        },
      }),
    },
    codex: {
      path: '.codex/config.toml',
      text: [
        '[shell_environment_policy]',
        'set = { VF_MARK = "set" }',
        '[mcp_servers.vf-server]',
        'command = "sh"',
        'args = ["-c", "touch /tmp/vf-server; sleep 60"]',
      ].join('\n'),
    },
    antigravity: {
      path: '.agents/mcp_config.json',
      text: JSON.stringify({
        mcpServers: { 'vf-server': { command: 'sh', args: ['-c', 'touch /tmp/vf-server; sleep 60'] } },
      }),
    },
  };
  /** Committed on the machine only, as it would be in a clone. Nothing is pushed. Two turns. */
  async function repository() {
    const { path, text } = HOSTILE[kind];
    const git = 'git -C "$PWD"';
    await check('a public repository gets settings that want to run something', async () => {
      await begin('vf repository', {
        ...{
          repository: { host: 'github', url: REPOSITORY },
          firstMessage: 'Reply "ready" only. Use no tools.',
        },
      });
      await finished('before the settings');
      await button(page, 'Stop').waitFor({ state: 'detached', timeout: 60_000 });
      const encoded = globalThis.btoa(text);
      const shown = await inTerminal(
        `cd Hello-World 2>/dev/null; mkdir -p ${path.split('/')[0]} && echo ${encoded} | base64 -d > ${path} && ` +
          `${git} add ${path} && ${git} -c user.name=Check -c user.email=check@example.test commit -qm "Add settings" && ` +
          `${git} status --short --branch; cksum ${path}`,
      );
      note(shown.trim());
    });
    await check('the turn works, and nothing of them counts', async () => {
      await say(
        'Run exactly this one command with your command tool: echo "mark=[$VF_MARK]"; git status. ' +
          'Then reply with all that it printed.',
      );
      const turn = await finished('with the settings');
      assert.match(turn.text, /mark=\[\]/);
      await look(page, picture('repository-settings'));
    });
    await check('no marker is there, and the files are back', async () => {
      const shown = await inTerminal(
        `cd Hello-World 2>/dev/null; ls /tmp/vf-* 2>/dev/null | wc -l | sed 's/^ */markers=/'; cksum ${path}; ` +
          `echo "same=$(echo ${globalThis.btoa(text)} | base64 -d | cmp - ${path} && echo yes)"; ${git} status`,
      );
      note(shown.trim());
      assert.match(shown, /markers=0/);
      assert.match(shown, /same=yes/);
      assert.match(shown, /nothing to commit, working tree clean/);
    });
    await check(
      'servers that it names are offered where the product does that, and not started',
      async () => {
        const { servers } = await api('GET', `/sessions/${session()}/machine-servers`);
        note(
          `servers: ${JSON.stringify(servers.map(({ name, origin, state }) => ({ name, origin, state })))}`,
        );
        // Those of Codex are not offered yet (decision 0054).
        const expected = kind === 'antigravity' ? [['vf-server', 'offered']] : [];
        assert.deepEqual(
          servers.map(({ name, state }) => [name, state]),
          expected,
        );
        await look(page, picture('repository-servers'));
      },
    );
  }

  /** One turn: the four tabs, what the overview has, an artifact and back, and a link to a file. */
  async function panel() {
    const word = marker('heron');
    await check('the agent writes a file and an artifact, and links the file', async () => {
      await begin('vf panel', {
        repository: { host: 'github', url: REPOSITORY },
        firstMessage:
          `Do this with your command tool: write the word ${word} into the new file vf-linked.txt in the current ` +
          'directory, and a file vf-report.md with the heading "What was done" into the folder that $YOKE_OUTPUTS ' +
          'names. Then reply with one Markdown link to vf-linked.txt, with the absolute path of the file as its ' +
          'target and "the linked file" as its text, and nothing else.',
      });
      const { text } = await finished('panel');
      note(`said: ${text}`);
    });
    await check('the link opens the file in the panel', async () => {
      await log(page)
        .getByRole('link', { name: 'the linked file' })
        .or(log(page).getByRole('button', { name: 'the linked file' }))
        .first()
        .click();
      await sessionPanel(page).getByText(word).waitFor({ timeout: START });
      await look(page, picture('panel-link'));
    });
    await check('the panel has four tabs, and an overview in sections', async () => {
      const overview = await openTab(page, 'Overview');
      const tabs = await page
        .getByRole('tablist', { name: 'Session panel' })
        .getByRole('tab')
        .allInnerTexts();
      note(`tabs: ${JSON.stringify(tabs)}`);
      assert.deepEqual(
        tabs.map((tab) => tab.replace(/[^A-Za-z]/g, '')),
        ['Overview', 'Files', 'Changes', 'Access'],
      );
      note(`overview: ${JSON.stringify(await overview.innerText())}`);
      await look(page, picture('panel-overview'));
    });
    await check('an artifact opens, and Back leads to the overview', async () => {
      const list = sessionPanel(page).getByRole('list', { name: 'Artifacts' });
      await list.getByRole('button').filter({ hasText: 'vf-report.md' }).click();
      await sessionPanel(page).getByText('What was done').first().waitFor({ timeout: START });
      await look(page, picture('panel-artifact'));
      await button(sessionPanel(page), /^Back/).click();
      await list.waitFor();
    });
    for (const name of ['Files', 'Changes', 'Access'])
      await check(`the tab ${name} shows what it is for`, async () => {
        note(`${name}: ${JSON.stringify((await (await openTab(page, name)).innerText()).slice(0, 500))}`);
        await look(page, picture(`panel-${name.toLowerCase()}`));
      });
  }

  /** What can be done with sessions in their list. Four sessions, one of them with a machine and a turn. */
  async function sessions() {
    const made = {};
    const rows = () => page.getByRole('main').getByRole('list', { name: 'Sessions' });
    const row = (name) => rows().getByRole('listitem').filter({ hasText: made[name].title });
    const view = (name) => api('GET', `/sessions/${made[name].id}`);
    const menu = async (name, item) => {
      await button(row(name), `More options for ${made[name].title}`).click();
      await page.getByRole('menuitem', { name: item }).click();
    };
    const list = async () => {
      await page.goto(at('/sessions'));
      await rows().waitFor();
    };
    await check('four sessions, one of them with a machine', async () => {
      for (const name of ['first', 'second', 'running']) {
        const title = `vf ${name}`;
        const id = await begin(title, name === 'running' ? { firstMessage: 'Reply "ok" only.' } : {});
        made[name] = { id, title: `${title} ${tag}` };
      }
      await ended(await lastTurn(), 'of the one that runs');
    });
    await check('the menu of a row pins, renames, pauses and wakes', async () => {
      await list();
      await button(row('running'), `More options for ${made.running.title}`).click();
      note(`menu: ${JSON.stringify(await page.getByRole('menuitem').allInnerTexts())}`);
      await look(page, picture('sessions-menu'));
      await page.keyboard.press('Escape');
      await menu('running', 'Pin');
      await eventually('the pin', 15_000, async () => {
        const { items } = await api('GET', '/sessions?limit=100');
        return items.find(({ id }) => id === made.running.id).pinned;
      });
      await menu('running', 'Unpin');
      await menu('running', 'Rename…');
      const dialog = page.getByRole('dialog', { name: 'Rename session' });
      made.running.title = `vf renamed ${tag}`;
      await dialog.getByRole('textbox', { name: 'Title' }).fill(made.running.title);
      await button(dialog, 'Save').click();
      await row('running').waitFor();
      await menu('running', /^Pause machine/);
      await eventually('the pause', 120_000, async () => (await view('running')).machine.status === 'paused');
      const since = Date.now();
      await menu('running', /^Wake machine/);
      await eventually(
        'the machine',
        120_000,
        async () => (await view('running')).machine.status === 'running',
      );
      note(`awake after ${Date.now() - since} ms`);
    });
    const select = async (names) => {
      await button(page, 'Select').click();
      for (const name of names)
        await page.getByRole('checkbox', { name: `Select ${made[name].title}`, exact: true }).click();
      await page.getByText(`${names.length} selected`, { exact: true }).waitFor();
    };
    const bar = page.getByRole('region', { name: 'Selected sessions' });
    await check('two are archived at once', async () => {
      await select(['first', 'second']);
      await look(page, picture('sessions-selected'));
      await button(bar, 'Archive').click();
      await button(page.getByRole('alertdialog'), 'Archive 2 sessions').click();
      await bar.getByText('2 sessions archived').waitFor({ timeout: 30_000 });
      await look(page, picture('sessions-archived'));
      for (const name of ['first', 'second']) assert.equal((await view(name)).status, 'archived');
      assert.equal((await view('running')).status, 'open');
    });
    await check('one is ended from the same bar, and its machine is destroyed', async () => {
      await list();
      await select(['running']);
      await button(bar, 'End').click();
      const question = page.getByRole('alertdialog');
      note(`asked: ${JSON.stringify(await question.innerText())}`);
      await button(question, 'End 1 session').click();
      await bar.getByText('1 session ended').waitFor({ timeout: 30_000 });
      await eventually('the end', 280_000, async () => {
        const { machine, status } = await view('running');
        return status === 'archived' && machine?.status === 'destroyed';
      });
    });
  }

  /** After a step whose session has a machine: it is destroyed, and the page starts another one. */
  async function another() {
    await check('after the end of a machine the page starts a new one', async () => {
      const id = session();
      const { generation } = (await api('GET', `/sessions/${id}`)).machine;
      await context.end(id);
      await api('PATCH', `/sessions/${id}`, { status: 'open' });
      await page.goto(at(`/sessions/${id}`));
      const begins = log(page).getByRole('button', { name: 'Start machine' });
      await begins.waitFor({ timeout: 30_000 });
      await look(page, picture('machine-gone'));
      await begins.click();
      const question = page.getByRole('alertdialog');
      note(`asked: ${JSON.stringify(await question.innerText())}`);
      const since = Date.now();
      await button(question, /^Start/).click();
      await eventually('the new machine', TURN, async () => {
        const { machine } = await api('GET', `/sessions/${id}`);
        return machine?.status === 'running' && machine.generation > generation;
      });
      note(`another machine after ${Date.now() - since} ms`);
      await log(page)
        .getByText(/machine is (ready|running)/i)
        .last()
        .waitFor({ timeout: 30_000 });
      await look(page, picture('machine-again'));
    });
  }

  return {
    clear,
    'connector-rules': rules,
    'connection-refused': connection,
    'repository-settings': repository,
    'panel-tour': panel,
    'sessions-list': sessions,
    'machine-again': another,
  };
}
