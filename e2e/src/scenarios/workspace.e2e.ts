import {
  GitAccountView,
  GitConnectStart,
  page,
  SessionOutputs,
  WorkspaceAnswer,
  type WorkspaceAnswerOf,
  type WorkspaceQuery,
  type WorkspaceQueryInput,
} from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { until } from '../support/settings.ts';

const COMMIT = '/git -c user.name=Fake -c user.email=fake@example.test commit -m';

async function connect(member: Browser): Promise<GitAccountView> {
  const start = await member.post(`${ORG}/git/accounts/oauth/start`, GitConnectStart, { host: 'github' });
  await member.leaveAndComeBack(`${start.authorizationUrl}&login=ada`);
  const [account] = (await member.get(`${ORG}/git/accounts`, page(GitAccountView))).items;
  if (!account) throw new Error('no account');
  return account;
}

it('shows the files, the history and the outputs of a session, and keeps the outputs after its end', async () => {
  // Not the one of the scenarios about repositories, who disconnects the account while this one works.
  const member = await Browser.signIn('member2');
  const account = await connect(member);
  const conversation = await Conversation.start(
    member,
    [
      '/write src/hello.ts export const hello = 1;',
      '/git add -A',
      `${COMMIT} "Say hello"`,
      '/write src/hello.ts export const hello = 2;',
      '/write $YOKE_OUTPUTS/report.md # What was done',
    ].join('\n'),
    { title: 'Say hello', repository: { host: 'github', fullName: 'acme/web' } },
  );
  await conversation.answer(await conversation.firstTurn());

  const queries = `${conversation.path}/workspace/query`;
  const ask = async <Kind extends WorkspaceQuery['kind']>(query: WorkspaceQueryInput & { kind: Kind }) =>
    (await member.post(queries, WorkspaceAnswer, query)) as WorkspaceAnswerOf<Kind>;

  // The files, from the workspace on.
  const { repositories } = await ask({ kind: 'overview' });
  const [repository] = repositories;
  if (!repository) throw new Error('no repository');
  const branch = `yoke/${conversation.id.slice(-8)}-say-hello`;
  expect(repository).toMatchObject({ branch, base: 'main', uncommitted: 1 });
  expect(repository.unpushed.map(({ subject }) => subject)).toEqual(['Say hello']);
  const { entries } = await ask({ kind: 'list', path: repository.path });
  expect(entries.find(({ name }) => name === 'src')).toMatchObject({ kind: 'directory', mark: 'modified' });
  expect((await ask({ kind: 'search', text: 'HELLO' })).paths).toEqual([`${repository.path}/src/hello.ts`]);
  const path = `${repository.path}/src/hello.ts`;
  const now = await ask({ kind: 'file', path });
  expect(Buffer.from(now.data, 'base64').toString()).toBe('export const hello = 2;\n');

  // The history, and one commit of it.
  const { commits } = await ask({ kind: 'log', repository: repository.path });
  const [made] = commits;
  if (!made) throw new Error('no commit');
  expect(made).toMatchObject({ subject: 'Say hello', author: 'Fake' });
  const then = await ask({ kind: 'file', path, commit: made.commit });
  expect(Buffer.from(then.data, 'base64').toString()).toBe('export const hello = 1;\n');
  const range = { kind: 'commit', commit: made.commit } as const;
  expect(
    (await ask({ kind: 'commit', repository: repository.path, commit: made.commit })).files,
  ).toMatchObject([{ path: 'src/hello.ts', change: 'added', additions: 1 }]);
  const diff = await ask({ kind: 'diff', repository: repository.path, range, path: 'src/hello.ts' });
  expect(diff.text).toContain('+export const hello = 1;');

  // Nothing outside of the workspace, nothing of the platform, and nobody else.
  const refusal = (body: object, browser = member) => browser.refusal(queries, post(body));
  expect(await refusal({ kind: 'file', path: '../../etc/passwd' })).toBe('400 validation_failed');
  expect(await refusal({ kind: 'list', path: '.yoke' })).toBe('422 workspace_failed');
  expect(await refusal({ kind: 'overview' }, await Browser.signIn('member'))).toBe('404 not_found');
  expect(await refusal({ kind: 'overview' }, await Browser.signIn('admin'))).toMatch(/^403 /);

  // The outputs are there when the machine is not.
  const outputs = () => member.get(`${conversation.path}/outputs`, SessionOutputs);
  const [report] = (await outputs()).artifacts;
  if (!report) throw new Error('no artifact');
  expect(report).toMatchObject({ path: 'outputs/report.md', fileKind: 'markdown' });
  expect(conversation.stream.all('artifact.saved')).toHaveLength(1);
  await member.call(`${conversation.path}/end`, { method: 'POST' });
  const after = await until('the end of the machine', 60, async () => {
    const seen = await outputs();
    return seen.files.reason === 'no_machine' && seen;
  });
  expect(after.artifacts).toEqual([report]);
  expect(after.overview?.repositories).toMatchObject([{ branch, unpushed: [{ subject: 'Say hello' }] }]);
  const kept = await member.fetch(`${conversation.path}/artifacts/${report.id}?download=1`);
  expect(kept.headers.get('content-disposition')).toMatch(/^attachment/);
  expect(await kept.text()).toBe('# What was done\n');
  expect(await refusal({ kind: 'overview' })).toMatch(/^4\d\d /);

  const { status } = await member.call(`${ORG}/git/accounts/${account.id}`, { method: 'DELETE' });
  expect(status).toBeLessThan(300);
});
