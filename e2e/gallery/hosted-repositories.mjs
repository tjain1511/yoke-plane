// Steps of `HOSTED_CHECK=experience` for repositories at GitHub, with an account that the person connected
// already. Everything here only reads there: no push, no pull request. The names of private repositories and
// of the account are never printed.
import assert from 'node:assert/strict';
import { openTab } from './session-panel.mjs';

const REPOSITORY = process.env.HOSTED_REPOSITORY || 'octocat/Hello-World';
const SECOND = process.env.HOSTED_SECOND_REPOSITORY || 'octocat/Spoon-Knife';
const START = 90_000;

export function repositories(context, tools) {
  const { api, check, eventually, tag, profile, harness } = context;
  const { note, ended, lastTurn, adopt, session, events, openTerminal } = tools;

  async function account() {
    const { items } = await api('GET', '/git/accounts');
    const found = items.find(({ host, status }) => host === 'github' && status === 'connected');
    assert.ok(found, 'connect a GitHub account first');
    return found;
  }

  const connect = () =>
    check('an account says what it may do, and a repository is found by any address', async () => {
      const { id } = await account();
      const checked = await api('POST', `/git/accounts/${id}/check`);
      const { total, private: hidden } = checked.repositories;
      note(`missing: ${JSON.stringify(checked.missing)}; lists ${total}, ${hidden} of them private`);
      for (const address of [
        REPOSITORY,
        `https://github.com/${REPOSITORY}`,
        `git@github.com:${REPOSITORY}.git`,
        `https://github.com/${REPOSITORY}/pulls`,
      ]) {
        const found = await api('POST', '/git/resolve', { address });
        assert.equal(found.repository?.fullName, REPOSITORY, address);
      }
    });

  const ask = (command) =>
    `Run exactly this with your command tool, once, and reply with nothing but its output:\n${command}`;

  /** A session of this check in these repositories, and what its first command said. */
  async function start(names, command, withAccount = true) {
    const accountId = withAccount ? (await account()).id : undefined;
    const { items: accounts } = await api('GET', '/harness-accounts');
    const { items: projects } = await api('GET', '/projects');
    const made = await api('POST', '/sessions', {
      ...{ title: `gh ${tag}`, projectId: projects.find(({ slug }) => slug === 'default').id },
      ...{
        harness: context.kind,
        providerProfileId: profile.id,
        model: harness.id,
        reasoningEffort: 'low',
      },
      harnessAccountId: accounts.find(({ label }) => label === context.account).id,
      ...{ maxLifetimeSeconds: 1_800, idleTimeoutSeconds: 900 },
      repositories: names.map((fullName) =>
        accountId ? { host: 'github', fullName, accountId } : { url: `https://github.com/${fullName}` },
      ),
      firstMessage: ask(command),
    });
    adopt(made.id);
    return (await ended(await lastTurn(), 'the first command')).answers.join('\n');
  }

  async function run(command) {
    const before = await lastTurn();
    await api('POST', `/sessions/${session()}/messages`, { body: ask(command) });
    const turnId = await eventually('the next turn', START, async () => {
      const now = await lastTurn();
      return now !== before && now;
    });
    return (await ended(turnId, 'the command')).answers.join('\n');
  }

  const cwd = () =>
    check('the agent starts in the repository, and has a command for pull requests', async () => {
      const first = await start([REPOSITORY], 'pwd; git rev-parse --show-toplevel; command -v gh');
      const name = REPOSITORY.split('/')[1];
      assert.equal(first.match(new RegExp(`/${name}\\s`, 'g'))?.length, 2, first);
      assert.match(first, /\/\.yoke\/git\/bin\/gh/);
      const second = await run('gh pr view; echo "code $?"');
      assert.match(second, /no pull request yet/);
      assert.match(second, /code 1/);
      assert.ok(!(await events()).some(({ type }) => type === 'repository.pushed'));
    });

  const several = () =>
    check('two repositories are cloned side by side, each with its own changes', async () => {
      const [one, two] = [REPOSITORY, SECOND].map((name) => name.split('/')[1]);
      const said = await start([REPOSITORY, SECOND], `basename "$PWD"; git -C ../${two} log --oneline -1`);
      assert.match(said, new RegExp(one));
      assert.match(said, /[0-9a-f]{7}/);
      await run(`echo checked > ../${two}/checked.txt; ls ../${two}`);
      const { repositories: held } = await api('GET', `/sessions/${session()}`);
      assert.deepEqual(
        held.map(({ fullName, directory, status }) => [fullName, directory, status]),
        [
          [REPOSITORY, one, 'ready'],
          [SECOND, two, 'ready'],
        ],
      );
      const views = await Promise.all(
        held.map(({ id }) => api('GET', `/sessions/${session()}/repository?repositoryId=${id}`)),
      );
      assert.deepEqual(
        // Null: nothing happened there since the clone.
        views.map(({ changes }) => changes?.counts.files ?? null),
        [null, 1],
      );
    });

  /** Only whether git got a credential is printed, never the credential. */
  const scope = () =>
    check('git signs in for the chosen repository only, although the account reaches more', async () => {
      await start([REPOSITORY], 'git log --oneline -1');
      const { repository } = await api('GET', `/sessions/${session()}`);
      const { access } = await api('GET', `/sessions/${session()}/repository`);
      assert.equal(access, 'selected');
      const { protocol, host } = new globalThis.URL(repository.url);
      const { page, org } = context;
      await page.goto(`${new globalThis.URL(page.url()).origin}/o/${org}/sessions/${session()}`);
      const { printed, enter, close } = await openTerminal();
      // The shell starts in the clone, whose git asks the control plane.
      for (const [name, mark, answers] of [
        [REPOSITORY, 'chosen', 1],
        [SECOND, 'other', 0],
      ]) {
        const asked = `protocol=${protocol.slice(0, -1)}\\nhost=${host}\\npath=${name}.git\\n\\n`;
        await enter(
          `echo ${mark}-$(printf '${asked}' | GIT_TERMINAL_PROMPT=0 git credential fill 2>/dev/null | grep -c ^password=)-end`,
        );
        await printed.getByText(`${mark}-${answers}-end`).waitFor({ timeout: 20_000 });
      }
      await close();
    });

  const picker = () =>
    check('a repository is found in the dialog by name and by address, with its branches', async () => {
      const { page, org } = context;
      await page.goto(`${new globalThis.URL(page.url()).origin}/o/${org}/new`);
      await page.getByRole('button', { name: 'Repository: Add repository' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a repository' });
      const search = dialog.getByRole('combobox', { name: 'Search repositories' });
      await dialog.getByRole('listbox', { name: 'Repositories' }).getByRole('option').first().waitFor();
      note(`${await dialog.getByRole('option').count()} repositories are shown at first`);
      await search.fill(`https://github.com/${REPOSITORY}/issues`);
      await dialog.getByRole('option', { name: new RegExp(`^${REPOSITORY}`) }).click();
      await dialog.getByRole('button', { name: 'Add' }).click();
      await dialog.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: `Repository: ${REPOSITORY}` }).waitFor();
    });

  const addLater = () =>
    check('a repository is added on the page while the session runs, and removed again', async () => {
      const { page, org } = context;
      const name = SECOND.split('/')[1];
      await start([REPOSITORY], 'git log --oneline -1');
      await page.goto(`${new globalThis.URL(page.url()).origin}/o/${org}/sessions/${session()}`);
      const overview = await openTab(page, 'Overview');
      const list = overview.getByRole('region', { name: 'Repositories' });
      await overview.getByRole('button', { name: 'Add…' }).click();
      await page.getByRole('menuitem', { name: 'Repository', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a repository' });
      await dialog
        .getByRole('combobox', { name: 'Search repositories' })
        .fill(`https://github.com/${SECOND}`);
      await dialog.getByRole('option', { name: new RegExp(`^${SECOND}`) }).click();
      await dialog.getByRole('button', { name: 'Add' }).click();
      await dialog.waitFor({ state: 'detached' });
      await eventually('the clone', START, async () => {
        const { repositories: held } = await api('GET', `/sessions/${session()}`);
        return held.find(({ fullName }) => fullName === SECOND)?.status === 'ready';
      });
      assert.match(await run(`git -C ../${name} log --oneline -1`), /[0-9a-f]{7}/);
      await list.getByRole('button', { name: `More for ${SECOND}` }).click();
      await page.getByRole('menuitem', { name: 'Remove from this session…' }).click();
      const confirm = page.getByRole('alertdialog', { name: `Remove ${SECOND}?` });
      await confirm.getByRole('checkbox').click();
      await confirm.getByRole('button', { name: 'Remove' }).click();
      await confirm.waitFor({ state: 'detached' });
      assert.match(await run(`test -e ../${name} && echo there || echo gone`), /gone/);
    });
  const startIn = (command, withAccount) => start([REPOSITORY], command, withAccount);
  return { startIn, connect, cwd, several, scope, picker, addLater };
}
