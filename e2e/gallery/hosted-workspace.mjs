// Steps of `HOSTED_CHECK=experience` for the files, the history and the outputs of a session, with a real
// harness in a public repository. The commit stays on the machine: nothing is pushed.
import assert from 'node:assert/strict';
import { button, log, look, send } from './real-browser.mjs';

const START = 90_000;
const DIRECTORY = 'Hello-World';
/** Which harness writes how is its own matter. What it leaves behind is checked. */
const WORK = [
  'Do exactly this with your command tool and then reply "done" only.',
  '1. Append the line "first line of the check" to the file README of this repository.',
  '2. Commit it, without pushing: git -c user.name=Check -c user.email=check@example.test commit -am "Say more"',
  '3. Append the line "second line of the check" to README and do not commit it.',
  '4. Write a file summary.md with the heading "What was done" into the folder that $YOKE_OUTPUTS names.',
].join('\n');

export function workspaceSteps(context, tools) {
  const { page, api, check, eventually, picture, tag, chooseRepository, end } = context;
  const { start, note, ended, lastTurn, session, events } = tools;
  const panel = () => page.getByRole('region', { name: 'Workspace' });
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
      note(`overview in ${Date.now() - since} ms: ${JSON.stringify(repositories[0])}`);
      assert.equal(repositories.length, 1);
      assert.equal(repositories[0].uncommitted, 1);
      const { path } = repositories[0];
      assert.ok(path.endsWith(DIRECTORY), path);

      await button(page, 'Workspace').click();
      const tree = panel().getByRole('tree', { name: 'Files of the workspace' });
      await tree.getByText(DIRECTORY, { exact: true }).click();
      await tree.getByRole('treeitem', { name: /^README, modified/ }).click();
      await panel().getByText('second line of the check').waitFor({ timeout: START });
      await look(page, picture('workspace-file'));

      await panel().getByRole('searchbox', { name: 'Find a file' }).fill('readme');
      await panel().getByRole('list', { name: 'Files found' }).getByRole('button').first().waitFor();
      const { entries } = await ask({ kind: 'list', path: '' });
      assert.ok(!entries.some(({ name }) => name === '.yoke'), 'the folder of the platform is shown');
      await assert.rejects(ask({ kind: 'list', path: '.yoke' }));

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
      await open('view=history');
      await panel()
        .getByRole('button', { name: /^Say more/ })
        .click();
      await panel().getByText('first line of the check').waitFor({ timeout: START });
      assert.equal(await panel().getByText('second line of the check').count(), 0);
      await look(page, picture('workspace-commit'));

      await open('view=changes&wide=true');
      await panel().getByText('second line of the check').first().waitFor({ timeout: START });
      await button(panel(), 'Before and after side by side').click();
      await look(page, picture('workspace-side-by-side'));
    });

  const outputs = () =>
    check('what a session produced stays when its machine is gone', async () => {
      await worked();
      const read = () => api('GET', `/sessions/${session()}/outputs`);
      const { artifacts, overview } = await read();
      note(`artifacts: ${JSON.stringify(artifacts)}`);
      assert.equal(artifacts.length, 1);
      assert.match(artifacts[0].path, /summary\.md$/);
      assert.equal(overview.repositories[0].unpushed.length, 1);
      assert.ok((await events()).some(({ type }) => type === 'artifact.saved'));

      await open('view=outputs');
      await panel().getByRole('list', { name: 'Branches' }).waitFor();
      await look(page, picture('workspace-outputs'));
      await end(session());
      await page.reload();
      await panel()
        .getByRole('list', { name: 'Artifacts' })
        .getByRole('button')
        .filter({ hasText: 'summary.md' })
        .click();
      await panel().getByText('What was done').waitFor({ timeout: START });
      await look(page, picture('workspace-outputs-after-the-end'));
      await log(page).waitFor();
    });

  return { files, history, outputs };
}
