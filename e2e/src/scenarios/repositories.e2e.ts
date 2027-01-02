import {
  GitAccountView,
  GitConnectStart,
  GitRepositoryList,
  page,
  type RepositoryAction,
  RepositoryOperation,
  RepositoryRemoval,
  SessionRepository,
  SessionRepositoryView,
  SshOpened,
} from '@yoke/contracts';
import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { accepted, Browser, post } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { PROMPT, until } from '../support/settings.ts';
import { onMachine } from '../support/ssh.ts';

const CONTROL = 'http://git-host:8722';
const PullRequests = z.array(
  z.object({ head: z.string(), base: z.string(), author: z.string(), draft: z.boolean() }),
);
const Control = z.object({
  counts: z.object({ refreshes: z.number() }),
  gitRequests: z.array(z.string()),
  pullRequests: PullRequests,
  pullRequestsOfApi: PullRequests,
});
const control = async (path = '') => Control.parse(await (await fetch(`${CONTROL}/${path}`)).json());

/** Connects the account of ada at the git host. */
async function connect(member: Browser): Promise<GitAccountView> {
  const { authorizationUrl } = await member.post(`${ORG}/git/accounts/oauth/start`, GitConnectStart, {
    host: 'github',
  });
  expect(await member.leaveAndComeBack(`${authorizationUrl}&login=ada`)).toBe(
    '/o/acme/settings/git?connect=success',
  );
  const [account] = (await member.get(`${ORG}/git/accounts`, page(GitAccountView))).items;
  if (!account) throw new Error('no account');
  return account;
}
const disconnect = async (member: Browser, { id }: GitAccountView) => {
  const { status } = await member.call(`${ORG}/git/accounts/${id}`, { method: 'DELETE' });
  expect(status).toBeLessThan(300);
};

it('clones a private repository of a connected GitHub account into the machine, and the agent works in it', async () => {
  const member = await Browser.signIn('member');
  const account = await connect(member);
  expect(account).toMatchObject({ login: 'ada', auth: 'app', status: 'connected' });
  const found = await member.get(
    `${ORG}/git/accounts/${account.id}/repositories?query=web`,
    GitRepositoryList,
  );
  expect(found.items).toMatchObject([{ fullName: 'acme/web', private: true, defaultBranch: 'main' }]);

  // Nobody else can use the account, not even an administrator.
  const admin = await Browser.signIn('admin');
  expect(await admin.refusal(`${ORG}/git/accounts/${account.id}/repositories`)).toBe('404 not_found');

  const conversation = await Conversation.start(member, '/read README.md', {
    repository: { host: 'github', fullName: 'acme/web', ref: 'feature/checkout' },
  });
  const answer = await conversation.answer(await conversation.firstTurn());
  expect(answer).toContain('the readme of acme/web');
  const steps = conversation.stream.all('repository.status');
  expect(steps.map(({ change }) => change)).toEqual(['cloning', 'cloned']);
  expect((await conversation.session()).repository).toMatchObject({
    fullName: 'acme/web',
    baseBranch: 'feature/checkout',
    branch: expect.stringMatching(/^yoke\/[0-9a-f]{8}/) as string,
    status: 'ready',
    problem: null,
  });
  expect(await conversation.ask('/read BRANCH')).toContain('feature/checkout');

  // Tokens end while the account is connected: another session gets a new one without anybody noticing.
  const before = await control('expire');
  const later = await Conversation.start(member, '/read README.md', {
    repository: { host: 'github', fullName: 'acme/web' },
  });
  expect(await later.answer(await later.firstTurn())).toContain('the readme of acme/web');
  const after = await control();
  expect(after.counts.refreshes).toBe(before.counts.refreshes + 1);
  expect(after.gitRequests).toContain('ada git-upload-pack acme/web');

  // The whole machine has the token of the connection, until there is none.
  const { username } = await member.post(`${later.path}/ssh`, SshOpened);
  const hasToken = 'test -n "$GITHUB_TOKEN" && test "$GH_TOKEN" = "$GITHUB_TOKEN" && echo yes || echo no';
  const tokenToBe = (answer: string) =>
    until(`the answer ${answer}`, PROMPT, async () => (await onMachine(username, hasToken)) === answer);
  await tokenToBe('yes');
  await disconnect(member, account);
  await tokenToBe('no');
  expect((await member.get(`${ORG}/git/accounts`, page(GitAccountView))).items).toEqual([]);
});

it('goes from a change of the agent to a merged pull request', async () => {
  const member = await Browser.signIn('member');
  const account = await connect(member);
  const conversation = await Conversation.start(member, '/write notes/today.md Written by the agent', {
    title: 'Take notes',
    repository: { host: 'github', fullName: 'acme/web' },
  });
  expect(await conversation.answer(await conversation.firstTurn())).toContain('Wrote notes/today.md');

  const path = `${conversation.path}/repository`;
  const work = () => member.get(path, SessionRepositoryView);
  const perform = async (action: RepositoryAction) => {
    const { id } = await member.post(`${path}/operations`, RepositoryOperation, action);
    return until(`the machine to ${action.kind}`, 30, async () => {
      const { outcome } = await member.get(`${path}/operations/${id}`, RepositoryOperation);
      return outcome ?? undefined;
    });
  };
  const { repository, changes, suggestion } = await work();
  const branch = `yoke/${conversation.id.slice(-8)}-take-notes`;
  expect(repository).toMatchObject({ branch, baseBranch: 'main', pullRequest: null });
  expect(changes).toMatchObject({
    counts: { files: 1, additions: 1, uncommitted: 1, ahead: 0 },
    files: [{ path: 'notes/today.md', change: 'added', state: 'uncommitted' }],
  });
  expect(await perform({ kind: 'diff', path: 'notes/today.md' })).toMatchObject({
    diff: { text: expect.stringContaining('+Written by the agent') as string },
  });
  expect(await perform({ kind: 'commit', message: suggestion.commitMessage })).toMatchObject({
    ok: true,
    commit: { subject: 'Take notes' },
  });
  expect(await perform({ kind: 'push' })).toMatchObject({ ok: true, pushed: 1 });

  const opened = await member.post(`${path}/pull-request`, SessionRepositoryView, suggestion.pullRequest);
  expect(opened.repository.pullRequest).toMatchObject({ state: 'open', draft: true, head: branch });
  const { pullRequests, gitRequests } = await control();
  expect(pullRequests).toEqual([{ head: branch, base: 'main', author: 'ada', draft: true }]);
  expect(gitRequests).toContain('ada git-receive-pack acme/web');

  // Somebody merges it at the host. The page asks when it is opened.
  await control(`merge/${String(opened.repository.pullRequest?.number)}`);
  await until('the merge to be seen', 40, async () => {
    const seen = await member.post(`${path}/pull-request/refresh`, SessionRepositoryView);
    return seen.repository.pullRequest?.state === 'merged';
  });
  const told = await until('the events', 10, () => {
    const events = conversation.stream.all('repository.pull_request');
    return events.length === 2 && events;
  });
  expect(told.map(({ before }) => before)).toEqual([null, 'open']);
  expect(conversation.stream.all('repository.committed')).toHaveLength(1);
  expect(conversation.stream.all('repository.pushed')).toMatchObject([{ branch, commits: 1 }]);

  // Only its owner writes to the repository.
  const admin = await Browser.signIn('admin');
  expect(await admin.refusal(`${path}/operations`, post({ kind: 'push' }))).toMatch(/^40[034] /);
  await disconnect(member, account);
});

it('lets the agent push and open the pull request, on a machine without the program of the host', async () => {
  const member = await Browser.signIn('member');
  const account = await connect(member);
  const conversation = await Conversation.start(member, '/shell pwd', {
    title: 'By the agent',
    repository: { host: 'github', fullName: 'acme/web' },
  });
  // It starts in the repository.
  expect(await conversation.answer(await conversation.firstTurn())).toMatch(/\/web$/m);
  const work = 'echo x > agent.txt && git add . && git commit -qm "Add a file" && git push -q -u origin HEAD';
  expect(
    await conversation.ask(`/shell ${work} && gh pr create --title "From the agent" --body "Done"`),
  ).toContain('Opened the draft pull request');
  const { repository } = await member.get(`${conversation.path}/repository`, SessionRepositoryView);
  const branch = `yoke/${conversation.id.slice(-8)}-by-the-agent`;
  expect(repository.pullRequest).toMatchObject({ title: 'From the agent', state: 'open', head: branch });
  expect((await control()).pullRequests).toContainEqual({
    head: branch,
    base: 'main',
    author: 'ada',
    draft: true,
  });
  await disconnect(member, account);
});

it('works in two repositories, and signs in for those only unless the settings give the whole account', async () => {
  const member = await Browser.signIn('member');
  const account = await connect(member);
  const conversation = await Conversation.start(member, '/shell pwd && cat README.md ../api/README.md', {
    title: 'In both',
    repositories: [
      { host: 'github', fullName: 'acme/web' },
      { host: 'github', fullName: 'acme/api' },
    ],
  });
  const first = await conversation.answer(await conversation.firstTurn());
  expect(first).toMatch(/\/web$/m);
  expect(first).toContain('the readme of acme/web\nthe readme of acme/api');
  const { repositories = [], repository } = await conversation.session();
  expect(repositories.map(({ fullName, directory }) => [fullName, directory])).toEqual([
    ['acme/web', 'web'],
    ['acme/api', 'api'],
  ]);
  expect(repository?.id).toBe(repositories[0]?.id);

  // Each has its own changes and its own pull request.
  const work = 'echo x > api.txt && git add . && git commit -qm "Add a file" && git push -q -u origin HEAD';
  expect(
    await conversation.ask(`/shell cd ../api && ${work} && gh pr create --title "Of the api" --body "Done"`),
  ).toContain('Opened the draft pull request');
  const view = (id = '') =>
    member.get(`${conversation.path}/repository?repositoryId=${id}`, SessionRepositoryView);
  const [web, api] = await Promise.all(repositories.map(({ id }) => view(id)));
  expect(web).toMatchObject({ access: 'selected', repository: { fullName: 'acme/web', pullRequest: null } });
  // Nothing happened there since the clone.
  expect(web?.changes).toBeNull();
  expect(api).toMatchObject({
    repository: { fullName: 'acme/api', pullRequest: { title: 'Of the api', state: 'open' } },
    changes: { counts: { files: 1, ahead: 1 } },
  });
  const branch = `yoke/${conversation.id.slice(-8)}-in-both`;
  expect((await control()).pullRequestsOfApi).toContainEqual({
    ...{ head: branch, base: 'main', author: 'ada', draft: true },
  });

  // The account could read this one too, but nobody chose it.
  const plans = `${String(repository?.url).replace('acme/web', 'acme/plans')}.git`;
  const read = `/shell git ls-remote ${plans} main || echo refused`;
  expect(await conversation.ask(read)).toContain('refused');
  expect((await control()).gitRequests).not.toContain('ada git-upload-pack acme/plans');
  const change = async (of: object) => {
    const body = { scope: 'user', changes: [{ key: 'git.repositoryAccess', ...of }] };
    expect(await member.refusal(`${ORG}/settings`, { method: 'PUT', body })).toBe('ok');
  };
  onTestFinished(() => change({ clear: true }));
  await change({ value: 'account' });
  const allowed = await conversation.ask(read);
  expect(allowed).toContain('refs/heads/main');
  expect(allowed).not.toContain('refused');
  expect((await view(repository?.id)).access).toBe('account');
  await disconnect(member, account);
});

it('gets another repository while it is open, and gives one back', async () => {
  const member = await Browser.signIn('member');
  const account = await connect(member);
  const conversation = await Conversation.start(member, '/read README.md', {
    title: 'One more',
    repository: { host: 'github', fullName: 'acme/web' },
  });
  await conversation.answer(await conversation.firstTurn());
  const path = `${conversation.path}/repositories`;
  const api = { host: 'github', fullName: 'acme/api' };
  const added = await member.post(path, SessionRepository, api);
  expect(added).toMatchObject({ fullName: 'acme/api', status: 'pending' });
  expect(await member.refusal(path, post(api))).toBe('400 validation_failed');

  // The machine clones it at once, without a message.
  const held = async () => (await conversation.session()).repositories ?? [];
  await until('the clone', 60, async () => (await held())[1]?.status === 'ready');
  expect(await conversation.ask('/shell pwd && cat ../api/README.md')).toMatch(
    /\/web\nthe readme of acme\/api/,
  );
  const remote = (await held())[1]?.url;
  const read = `/shell git ls-remote ${String(remote)}.git main || echo refused`;
  expect(await conversation.ask(read)).toContain('refs/heads/main');

  // Without it git does not sign in there any more. Its files go only when somebody says so.
  const { operation } = accepted(
    await member.call(`${path}/${String(added.id)}?files=delete`, { method: 'DELETE' }),
    RepositoryRemoval,
  );
  if (!operation) throw new Error('the machine was not asked to delete the files');
  await until('the files to be gone', 30, async () => {
    const at = `${conversation.path}/repository/operations/${operation.id}`;
    return (await member.get(at, RepositoryOperation)).outcome?.ok;
  });
  expect((await held()).map(({ fullName }) => fullName)).toEqual(['acme/web']);
  expect(await conversation.ask('/shell ls ..')).not.toMatch(/^api$/m);
  expect(await conversation.ask(read)).toContain('refused');
  await disconnect(member, account);
});
