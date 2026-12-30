// Steps of `HOSTED_CHECK=experience` for repositories at GitHub, with an account that the person connected
// already. Everything here only reads there: no push, no pull request. The names of private repositories and
// of the account are never printed.
import assert from 'node:assert/strict';

const REPOSITORY = process.env.HOSTED_REPOSITORY || 'octocat/Hello-World';
const START = 90_000;

export function repositories(context, tools) {
  const { api, check, eventually, undo, end, tag, profile, harness } = context;
  const { note, ended, lastTurn, use, session, events } = tools;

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

  const cwd = () =>
    check('the agent starts in the repository, and has a command for pull requests', async () => {
      const { id: accountId } = await account();
      const { items: accounts } = await api('GET', '/harness-accounts');
      const { items: projects } = await api('GET', '/projects');
      const ask = (command) =>
        `Run exactly this with your command tool, once, and reply with nothing but its output:\n${command}`;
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
        repository: { host: 'github', fullName: REPOSITORY, accountId },
        firstMessage: ask('pwd; git rev-parse --show-toplevel; command -v gh'),
      });
      use(made.id);
      undo.push([`session ${made.id}`, () => end(made.id)]);
      const first = (await ended(await lastTurn(), 'where it is')).answers.join('\n');
      const name = REPOSITORY.split('/')[1];
      assert.equal(first.match(new RegExp(`/${name}\\s`, 'g'))?.length, 2, first);
      assert.match(first, /\/\.yoke\/git\/bin\/gh/);

      const before = await lastTurn();
      await api('POST', `/sessions/${session()}/messages`, { body: ask('gh pr view; echo "code $?"') });
      const turnId = await eventually('the next turn', START, async () => {
        const now = await lastTurn();
        return now !== before && now;
      });
      const second = (await ended(turnId, 'the command')).answers.join('\n');
      assert.match(second, /there is no pull request yet/);
      assert.match(second, /code 1/);
      assert.ok(!(await events()).some(({ type }) => type === 'repository.pushed'));
    });
  return { connect, cwd };
}
