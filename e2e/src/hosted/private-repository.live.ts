import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  type Approval,
  AuditEntry,
  GitAccountView,
  GitBranch,
  GitRepositoryList,
  HarnessAccountView,
  type MachineView,
  page,
  ProviderProfileDetail,
  ProviderProfileList,
  type SettingChange,
  SettingsView,
} from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, newSession, ORG } from '../support/conversation.ts';
import { until } from '../support/settings.ts';
import { harness, inTerminal, kind, login, providers, report, required } from './installation.ts';

// A private repository at GitHub, cloned with a personal access token:
// `HOSTED_CHECK=private-repository e2e/hosted-live.sh`. Nothing is written to GitHub: the agent only
// counts lines, and the terminal only fetches. The name of the repository and what is in it are never
// shown, because they belong to somebody.

/** `owner/name`, private, with a README.md. */
const REPOSITORY = required('HOSTED_REPOSITORY');
const REF = required('HOSTED_REPOSITORY_REF');
const TOKEN = required('GITHUB_ACCESS_TOKEN');
/** Whether to wait for the pause, where the provider has one. */
const PAUSE = process.env['HOSTED_IDLE'] !== '';
const IDLE = 90;
const TURN = 600;
const OWNERS = 'git.allowedOwners';

let person: Browser;
let account: HarnessAccountView | undefined;
let gitAccount: GitAccountView | undefined;
let profileId: string | undefined;
let session: Conversation | undefined;
const conversation = (): Conversation => {
  if (!session) throw new Error('the session was not started');
  return session;
};
const machine = async (): Promise<MachineView | null> => (await conversation().session()).machine;
const hidden = (text: string): string =>
  text.replaceAll(REPOSITORY, '<repository>').replaceAll(REPOSITORY.split('/')[1] ?? '', '<name>');
const note = (what: string): void => {
  report(`${new Date().toISOString()} ${hidden(what)}`);
};

const readOnly = (approval: Approval): boolean =>
  !/push|commit|branch|remote|\bgh\b|curl|wget/i.test(JSON.stringify(approval.arguments));

/** Waits for the end of a turn in the mode "ask" and returns its answer. */
async function finish(what: string, turnId: string): Promise<string> {
  const talk = conversation();
  const since = performance.now();
  const decided = new Set<string>();
  await until(`the end of the turn (${what})`, TURN, async () => {
    const events = talk.stream.ofTurn(turnId);
    for (const event of events) {
      if (event.type !== 'approval.required' || decided.has(event.approval.id)) continue;
      decided.add(event.approval.id);
      const decision = readOnly(event.approval) ? 'allow' : 'deny';
      note(`asked for ${event.approval.tool}, answer: ${decision}`);
      expect(await talk.decide(event.approval, decision)).toBe('ok');
    }
    return events.some(({ type }) => /^turn\.(completed|failed|interrupted)$/.test(type));
  });
  const answer = await talk.answer(turnId);
  const seconds = ((performance.now() - since) / 1000).toFixed(1);
  note(`${what}: ${seconds} s, ${String(answer.length)} characters answered`);
  return answer;
}

/** Runs commands that print `name=<number>` lines, and returns those only. */
async function counts(command: string): Promise<Record<string, number>> {
  const shown = await inTerminal(conversation(), `echo; ${command}`);
  return Object.fromEntries(
    [...shown.matchAll(/^([a-z][a-z-]*)=(\d+)\r?$/gm)].map(
      ([, name = '', value]) => [name, Number(value)] as const,
    ),
  );
}

/** What `git fetch` ends with, and what it says without the name of the repository. */
async function fetchInTerminal(): Promise<{ exit: number; said: string }> {
  const shown = await inTerminal(conversation(), 'clear; echo; git fetch origin; echo "fetch=$?"');
  const exit = Number(/^fetch=(\d+)\r?$/m.exec(shown)?.[1] ?? Number.NaN);
  const lines = shown.split(/\r?\n/).filter((line) => /^(yoke|fatal|error|remote):/.test(line));
  return { exit, said: hidden(lines.join(' | ')) };
}

const cloneSteps = () => conversation().stream.all('repository.status');
const refused = async (repository: object): Promise<string> => {
  const input = await newSession(person, undefined, {
    harness,
    ...(account && { harnessAccountId: account.id }),
    ...(profileId !== undefined && { providerProfileId: profileId }),
    title: 'gitcheck: must be refused',
    ...repository,
  });
  const { status, body } = await person.call(`${ORG}/sessions`, post(input));
  if (status < 400) {
    const { id } = body as { id: string };
    await person.call(`${ORG}/sessions/${id}/end`, post());
    return 'not refused';
  }
  const { error } = body as { error: { code: string; message: string } };
  return `${String(status)} ${error.code}: ${hidden(error.message)}`;
};
const wanted = { repository: { host: 'github' as const, fullName: REPOSITORY, ref: REF } };

async function disconnect(): Promise<void> {
  if (!gitAccount) return;
  const { status } = await person.call(`${ORG}/git/accounts/${gitAccount.id}`, { method: 'DELETE' });
  note(`git account removed: ${String(status)}`);
  if (status < 300) gitAccount = undefined;
}

beforeAll(async () => {
  person = await Browser.signInAs(required('HOSTED_USER'), required('HOSTED_PASSWORD'));
});

// Whatever happened, the machine must go, and nothing that was connected may stay.
afterAll(async () => {
  if (session) {
    session.stream.close();
    if ((await session.session()).status === 'open') await session.end();
    await until('the machine to be destroyed', 280, async () => {
      await sleep(1_000);
      return (await machine())?.status === 'destroyed';
    }).then(
      () => {
        note('the session ended and its machine is destroyed');
      },
      (error: unknown) => {
        note(`THE MACHINE MAY STILL EXIST: ${String(error)}`);
      },
    );
  }
  await disconnect();
  if (profileId !== undefined) {
    const { name, disabled } = await person.post(
      `${ORG}/provider-profiles/${profileId}/disable`,
      ProviderProfileDetail,
    );
    note(`profile ${name} disabled: ${String(disabled)}`);
  }
  if (account) {
    const removed = await person.refusal(`${ORG}/harness-accounts/${account.id}`, { method: 'DELETE' });
    note(`harness account ${account.label} removed: ${removed}`);
  }
});

describe(`a private repository with ${harness} on ${kind}`, () => {
  it('connects a personal access token, and refuses what is not one', async () => {
    // Connecting the same person at GitHub again would take the place of what somebody uses here.
    const { items } = await person.get(`${ORG}/git/accounts`, page(GitAccountView));
    if (items.length > 0) throw new Error('this person has a git account here already');
    const connect = async (token: string) => {
      const { status, body } = await person.call(`${ORG}/git/accounts`, {
        method: 'POST',
        body: { host: 'github', token },
      });
      return { status, body };
    };
    for (const [what, token] of [
      ['a classic token that GitHub does not know', `ghp_${'x'.repeat(36)}`],
      ['a fine-grained token that GitHub does not know', `github_pat_${'x'.repeat(82)}`],
    ] as const) {
      const { status, body } = await connect(token);
      note(`${what}: ${String(status)} ${JSON.stringify(body)}`);
      expect(status).toBeGreaterThanOrEqual(400);
    }
    const { status, body } = await connect(TOKEN);
    expect(status).toBe(201);
    gitAccount = GitAccountView.parse(body);
    const { login: name, auth, status: state, expiresAt } = gitAccount;
    note(`connected as ${name}, ${auth}, ${state}, until ${String(expiresAt)}`);
    expect(gitAccount).toMatchObject({ auth: 'token', status: 'connected' });
  });

  it('lists private repositories and their branches', async () => {
    const path = `${ORG}/git/accounts/${gitAccount?.id ?? ''}`;
    const all = await person.get(`${path}/repositories?limit=100`, GitRepositoryList);
    const isPrivate = all.items.filter((item) => item.private).length;
    note(`${String(all.items.length)} repositories, ${String(isPrivate)} of them private`);
    const query = encodeURIComponent(REPOSITORY);
    const found = await person.get(`${path}/repositories?query=${query}`, GitRepositoryList);
    expect(found.items.find(({ fullName }) => fullName === REPOSITORY)?.private).toBe(true);
    const branches = await person.get(`${path}/branches?repository=${query}`, page(GitBranch));
    note(`${String(branches.items.length)} branches`);
    expect(branches.items.some(({ name }) => name === REF)).toBe(true);
  });

  it('clones it into the machine, where the agent reads a file', async () => {
    const values = providers[kind]?.();
    if (!values) throw new Error(`unknown provider ${kind}`);
    const name = `features ${kind} ${harness}`;
    const path = `${ORG}/provider-profiles`;
    const known = (await person.get(path, ProviderProfileList)).items.find((item) => item.name === name);
    const { id } = known
      ? await person.post(`${path}/${known.id}/versions`, ProviderProfileDetail, values)
      : await person.post(path, ProviderProfileDetail, { kind, name, ...values });
    profileId = id;
    const [checked] = (await person.post(`${path}/${id}/validate`, ProviderProfileDetail, {})).versions;
    expect(checked?.validation).toMatchObject({ state: 'valid', problems: [] });
    await person.post(`${path}/${id}/enable`, ProviderProfileDetail, {});
    account = await person.post(`${ORG}/harness-accounts`, HarnessAccountView, {
      harness,
      mode: 'subscription_stored',
      scope: 'personal',
      label: `gitcheck ${String(randomInt(1_000_000))}`,
      credential: login(),
    });
    session = await Conversation.start(
      person,
      'Run `wc -l < README.md` in your shell and reply with the number only. Do nothing else, and change ' +
        'nothing.',
      {
        harness,
        harnessAccountId: account.id,
        providerProfileId: profileId,
        ...wanted,
        permissionMode: 'ask',
        title: `gitcheck: ${harness} on ${kind}`,
        idleTimeoutSeconds: PAUSE ? IDLE : 600,
        maxLifetimeSeconds: 2_400,
        keepOpen: true,
      },
    );
    note(`session ${session.id}`);
    const answer = await finish('first turn', await session.firstTurn());
    note(`repository: ${JSON.stringify(cloneSteps().map(({ change, seconds }) => ({ change, seconds })))}`);
    expect(cloneSteps().map(({ change }) => change)).toEqual(['cloning', 'cloned']);
    expect((await session.session()).repository).toMatchObject({
      status: 'ready',
      problem: null,
      branch: REF,
    });
    const { lines } = await counts('echo "lines=$(wc -l < README.md | tr -d " ")"');
    const said = JSON.stringify(answer.trim().slice(0, 40));
    note(`README.md has ${String(lines)} lines, the agent said ${said}`);
    expect(Number(/\d+/.exec(answer)?.[0])).toBe(lines);
  });

  // By how such tokens begin, because the token itself must not be typed into a terminal. The second
  // form is how git writes it into a header. The control file shows that the search finds both.
  it('leaves no token on the machine, and git signs in all the same', async () => {
    const plain = 'github_pat_[A-Za-z0-9_]{20}';
    const encoded = 'eC1hY2Nlc3MtdG9rZW46Z2l0aHViX3BhdF[A-Za-z0-9+/=]{20}';
    const some = 'x'.repeat(24);
    const found = await counts(
      `P='${plain}|${encoded}'; ` +
        `printf 'github_%s\\neC1hY2Nlc3MtdG9rZW46Z2l0aHViX3BhdF%s\\n' pat_${some} ${some} ` +
        `> ~/gitcheck-control; ` +
        `echo "control=$(grep -cE "$P" ~/gitcheck-control)"; rm ~/gitcheck-control; ` +
        `echo "config=$(grep -cE "$P" .git/config)"; ` +
        `echo "url=$(git remote -v | grep -cE "$P|@")"; ` +
        `echo "env=$(env | grep -cE "$P")"; ` +
        `echo "processes=$(cat /proc/[0-9]*/environ /proc/[0-9]*/cmdline 2>/dev/null | ` +
        `tr '\\0' '\\n' | grep -cE "$P")"; ` +
        `echo "stores=$(ls ~/.git-credentials ~/.config/git/credentials ~/.netrc 2>/dev/null | ` +
        `wc -l | tr -d " ")"; ` +
        `echo "files=$(grep -rlaE "$P" ~ "$PWD" /tmp /etc /var/lib/yoke /var/log 2>/dev/null | ` +
        `wc -l | tr -d " ")"`,
    );
    note(`on the machine: ${JSON.stringify(found)}`);
    expect(found).toEqual({ control: 2, config: 0, url: 0, env: 0, processes: 0, stores: 0, files: 0 });
    const version = await inTerminal(conversation(), 'git --version');
    note(/git version \S+/.exec(version)?.[0] ?? 'no git');
    const fetched = await fetchInTerminal();
    note(`git fetch: ${JSON.stringify(fetched)}`);
    expect(fetched.exit).toBe(0);
  });

  it.runIf(PAUSE)('fetches after a pause without another clone', async () => {
    const before = await machine();
    await until('the machine to be paused', IDLE + 240, async () => {
      await sleep(1_000);
      return (await machine())?.status === 'paused';
    });
    note(`machine ${String(before?.generation)} is paused`);
    await sleep(20_000);
    await finish('turn after the pause', await conversation().send('Without any tools: reply "ok" only.'));
    const after = await machine();
    const steps = cloneSteps().map(({ change }) => change);
    note(`machine ${String(after?.generation)} is ${String(after?.status)}, repository: ${steps.join(', ')}`);
    expect(after?.generation).toBe(before?.generation);
    expect(steps).toEqual(['cloning', 'cloned']);
    const fetched = await fetchInTerminal();
    note(`git fetch: ${JSON.stringify(fetched)}`);
    expect(fetched.exit).toBe(0);
  });

  it('refuses an owner that the settings do not allow', async () => {
    const own = async () =>
      (await person.get(`${ORG}/settings`, SettingsView)).settings.find(({ key }) => key === OWNERS)?.own ??
      null;
    const change = async (changed: Omit<SettingChange, 'key'>) => {
      const body = { scope: 'organization', changes: [{ key: OWNERS, ...changed }] };
      const { status, body: answer } = await person.call(`${ORG}/settings`, { method: 'PUT', body });
      expect(status, JSON.stringify(answer)).toBeLessThan(300);
    };
    const before = await own();
    note(`the setting before: ${JSON.stringify(before)}`);
    let answer: string;
    try {
      await change({ value: ['github/nobody-with-this-name'] });
      answer = await refused(wanted);
    } finally {
      await change(
        before?.value === undefined ? { clear: true } : { value: before.value, locked: before.locked },
      );
    }
    note(`with another owner: ${answer}`);
    note(`the setting after: ${JSON.stringify(await own())}`);
    expect(await own()).toEqual(before);
    expect(answer).toMatch(/^422 not_allowed_by_policy/);
  });

  it('cannot fetch after the account was disconnected, and starts nothing with it', async () => {
    const id = gitAccount?.id;
    await disconnect();
    expect((await person.get(`${ORG}/git/accounts`, page(GitAccountView))).items).toEqual([]);
    const fetched = await fetchInTerminal();
    note(`git fetch: ${JSON.stringify(fetched)}`);
    const answer = await refused(wanted);
    note(`a new session: ${answer}`);
    expect(fetched.exit).toBeGreaterThan(0);
    expect(fetched.said).toContain('disconnected');
    expect(answer).toContain(' git_account_required');
    const { items } = await person.get(`${ORG}/audit?limit=100`, page(AuditEntry));
    const actions = items
      .filter(({ targetId }) => targetId === id)
      .map(({ action, outcome }) => `${action} ${outcome}`);
    note(`audit, newest first: ${actions.join(', ')}`);
    expect(actions).toEqual(expect.arrayContaining(['git_credential.issue ok', 'git_account.disconnect ok']));
  });

  it('never shows a credential to the browser', () => {
    const values = Object.values(providers[kind]?.().credentials ?? {}) as string[];
    for (const value of [...values, login(), TOKEN]) {
      expect(person.received.some((text) => text.includes(value))).toBe(false);
    }
  });
});
