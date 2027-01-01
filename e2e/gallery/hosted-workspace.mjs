// Steps of `HOSTED_CHECK=experience` for the files, the history and the outputs of a session, with a real
// harness in two public repositories. The commits stay on the machine: nothing is pushed.
import assert from 'node:assert/strict';
import { button, log, look, problems, send } from './real-browser.mjs';
import { openTab, sessionPanel } from './session-panel.mjs';

const START = 90_000;
const DIRECTORY = 'Hello-World';
const SECOND = 'octocat/Spoon-Knife';
const SECOND_DIRECTORY = 'Spoon-Knife';
/** Which harness writes how is its own matter. What it leaves behind is checked. */
const WORK = [
  'Do exactly this with your command tool and then reply "done" only.',
  '1. Append the line "first line of the check" to the file README of this repository.',
  '2. Commit it, without pushing: git -c user.name=Check -c user.email=check@example.test commit -am "Say more"',
  '3. Append the line "second line of the check" to README and do not commit it.',
  `4. Append the line "line of the second repository" to ../${SECOND_DIRECTORY}/README.md and commit it there, without pushing: git -C ../${SECOND_DIRECTORY} -c user.name=Check -c user.email=check@example.test commit -am "Say it there too"`,
  '5. Write a file summary.md with the heading "What was done" into the folder that $YOKE_OUTPUTS names.',
].join('\n');

export function workspaceSteps(context, tools) {
  const { page, api, check, eventually, picture, tag, chooseRepository, end } = context;
  const { start, note, ended, lastTurn, session, events } = tools;
  const panel = () => sessionPanel(page);
  const ask = (query) => api('POST', `/sessions/${session()}/workspace/query`, query);
  const open = async (search) => {
    const url = new globalThis.URL(page.url());
    await page.goto(`${url.origin}${url.pathname}?${search}`);
    await panel().waitFor();
  };

  /** One turn for all three steps. */
  async function worked() {
    if (session() !== undefined) return;
    await start(async () => {
      await chooseRepository();
      await chooseRepository(SECOND);
      await page.getByRole('textbox', { name: 'Message' }).focus();
      await page.keyboard.insertText(`vw ${tag}: ${WORK.replaceAll('\n', ' ')}`);
    });
    await ended(await lastTurn(), 'in a repository');
  }

  const files = () =>
    check('the files of the machine are in the browser, and nothing of the platform', async () => {
      await worked();
      const since = Date.now();
      const { repositories } = await ask({ kind: 'overview' });
      note(`overview in ${Date.now() - since} ms: ${JSON.stringify(repositories)}`);
      assert.deepEqual(
        repositories.map(({ path, uncommitted, unpushed }) => [path, uncommitted, unpushed.length]).sort(),
        [
          [DIRECTORY, 1, 1],
          [SECOND_DIRECTORY, 0, 1],
        ],
      );
      const path = DIRECTORY;

      await openTab(page, 'Files');
      const tree = panel().getByRole('tree', { name: 'Files of the workspace' });
      await tree.getByText(DIRECTORY, { exact: true }).click();
      await tree.getByRole('treeitem', { name: /^README, modified/ }).click();
      await panel().getByText('second line of the check').waitFor({ timeout: START });
      await look(page, picture('workspace-file'));

      // Beside the conversation there is room for the tree or for the file.
      await button(panel(), 'Back to the files').click();
      await panel().getByRole('searchbox', { name: 'Find a file' }).fill('readme');
      await panel().getByRole('list', { name: 'Files found' }).getByRole('button').first().waitFor();
      const { entries } = await ask({ kind: 'list', path: '' });
      assert.ok(!entries.some(({ name }) => name === '.yoke'), 'the folder of the platform is shown');
      const known = problems.length;
      await assert.rejects(ask({ kind: 'list', path: '.yoke' }));
      // The browser reports the refusal too.
      problems.push(...problems.splice(known).filter((one) => !/status of 422/.test(one)));

      // And again after a turn, without anybody asking.
      await open(`view=files&path=${path}/README`);
      await panel().getByText('second line of the check').waitFor({ timeout: START });
      const before = await lastTurn();
      await send(page, 'Append the line "third line of the check" to README. Reply "done" only.');
      const turnId = await eventually('the next turn', START, async () => {
        const now = await lastTurn();
        return now !== before && now;
      });
      await ended(turnId, 'that changes the open file');
      await panel().getByText('third line of the check').waitFor({ timeout: START });
    });

  const history = () =>
    check('commits, and what is changed since, can be read side by side', async () => {
      await worked();
      await open(`view=history&repository=${DIRECTORY}`);
      await panel()
        .getByRole('button', { name: /^Say more/ })
        .click();
      await panel().getByText('first line of the check').waitFor({ timeout: START });
      assert.equal(await panel().getByText('second line of the check').count(), 0);
      await look(page, picture('workspace-commit'));

      await open(`view=history&repository=${SECOND_DIRECTORY}`);
      await panel()
        .getByRole('button', { name: /^Say it there too/ })
        .click();
      await panel().getByText('line of the second repository').waitFor({ timeout: START });
      assert.equal(
        await panel()
          .getByRole('button', { name: /^Say more/ })
          .count(),
        0,
      );
      await look(page, picture('workspace-second-commit'));

      await open(`view=changes&repository=${DIRECTORY}&wide=true`);
      await panel().getByText('second line of the check').first().waitFor({ timeout: START });
      await button(panel(), 'Before and after side by side').click();
      await look(page, picture('workspace-side-by-side'));
    });

  /** What a person would say, in a session of its own: nothing before it names the folder. */
  const saved = () =>
    check('a result that somebody asks to save as a file is among the outputs', async () => {
      assert.equal(session(), undefined, 'run this step alone');
      await start(async () => {
        await chooseRepository();
        await page.getByRole('textbox', { name: 'Message' }).focus();
        await page.keyboard.insertText('Work out 17 times 23 and save the result as a file.');
      });
      await ended(await lastTurn(), 'that saves a result');
      const { artifacts } = await api('GET', `/sessions/${session()}/outputs`);
      const { repositories } = await ask({ kind: 'overview' });
      note(`artifacts: ${artifacts.map(({ path }) => path).join(', ')}`);
      note(
        `uncommitted: ${repositories.map(({ path, uncommitted }) => `${path} ${uncommitted}`).join(', ')}`,
      );
      assert.ok(artifacts.length > 0);
    });

  const outputs = () =>
    check('what a session produced stays when its machine is gone', async () => {
      await worked();
      const { artifacts, overview } = await api('GET', `/sessions/${session()}/outputs`);
      note(`artifacts: ${JSON.stringify(artifacts)}`);
      assert.ok(artifacts.some(({ path }) => path.endsWith('summary.md')));
      assert.deepEqual(
        overview.repositories.map(({ unpushed }) => unpushed.length),
        [1, 1],
      );
      assert.ok((await events()).some(({ type }) => type === 'artifact.saved'));

      await open('view=overview');
      await panel().getByRole('list', { name: 'Artifacts' }).waitFor();
      await look(page, picture('workspace-artifacts'));
      await end(session());
      await open('view=history');
      for (const name of [DIRECTORY, SECOND_DIRECTORY]) {
        for (const title of ['Commits not pushed', 'Branches']) {
          await panel()
            .getByRole('heading', { name: new RegExp(`^${title}.*${name}`) })
            .waitFor({ timeout: START });
        }
      }
      await look(page, picture('workspace-history-after-the-end'));
      await open('view=overview');
      await panel()
        .getByRole('list', { name: 'Artifacts' })
        .getByRole('button')
        .filter({ hasText: 'summary.md' })
        .click();
      await panel().getByText('What was done').waitFor({ timeout: START });
      await look(page, picture('workspace-artifact-after-the-end'));
      await log(page).waitFor();
    });

  return { files, history, saved, outputs };
}
