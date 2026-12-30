import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AccountLimits,
  type Approval,
  AuditEntry,
  type ComputeKind,
  HarnessAccountView,
  type MachineView,
  page,
  ProviderProfileDetail,
  ProviderProfileList,
  RefreshedLimits,
  Session,
  SessionUsage,
  type TurnChange,
  type TurnCost,
  UsageReport,
} from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import type { EventOf } from '../support/event-stream.ts';
import { until } from '../support/settings.ts';
import { harness, inTerminal, kind, login, providers, report, required } from './installation.ts';

// Permission modes, models, tokens and limits, a public repository, and a move to another provider, all
// in one session with a real harness: `HOSTED_CHECK=features e2e/hosted-live.sh`. The prompts are short,
// because every turn uses the plan of a person.

/** Nowhere when it is empty. */
const MOVE_TO = (process.env['HOSTED_MOVE_TO'] ?? '') as ComputeKind | '';
/** Public, with nothing but one line in the file README. */
const REPOSITORY = 'https://github.com/octocat/Hello-World';
/** One that is not the default, and how the CLI calls it. */
const OTHER_MODEL =
  harness === 'claude-code'
    ? { model: 'haiku', reported: /haiku/ }
    : { model: 'gpt-6-luna', reported: /gpt-6-luna/ };
/** For one turn, with a new machine and its installation before it. */
const TURN = 600;
const WORD = `heron-${String(randomInt(1_000, 9_999))}`;

let person: Browser;
let account: HarnessAccountView | undefined;
let session: Conversation | undefined;
const profiles = new Map<ComputeKind, string>();
/** The turns so far with what they used. */
const turns: { what: string; id: string; cost: TurnCost }[] = [];
const conversation = (): Conversation => {
  if (!session) throw new Error('the session was not started');
  return session;
};
const machine = async (): Promise<MachineView | null> => (await conversation().session()).machine;
const machineToBeGone = () =>
  until('the machine to be destroyed', 280, async () => {
    await sleep(1_000);
    return (await machine())?.status === 'destroyed';
  });
/** With the time of day, to compare with the provider's own list. */
const note = (what: string): void => {
  report(`${new Date().toISOString()} ${what}`);
};

interface Finished {
  answer: string;
  approvals: Approval[];
  tools: string[];
  cost: TurnCost;
  started: EventOf<'turn.started'>;
}

/** Waits for the end of a turn, answers its questions with `decision`, and reports what it did. */
async function finish(what: string, turnId: string, decision?: 'allow' | 'deny'): Promise<Finished> {
  const talk = conversation();
  const since = performance.now();
  const approvals: Approval[] = [];
  await until(`the end of the turn (${what})`, TURN, async () => {
    const events = talk.stream.ofTurn(turnId);
    for (const event of events) {
      if (event.type !== 'approval.required') continue;
      const { approval } = event;
      if (approvals.some(({ id }) => id === approval.id)) continue;
      approvals.push(approval);
      note(`asked for ${approval.connector}/${approval.tool}, answer: ${String(decision)}`);
      if (!decision) throw new Error(`${what}: nobody should be asked`);
      expect(await talk.decide(approval, decision)).toBe('ok');
    }
    return events.some(({ type }) => /^turn\.(completed|failed|interrupted)$/.test(type));
  });
  const seconds = ((performance.now() - since) / 1000).toFixed(1);
  const answer = await talk.answer(turnId);
  const events = talk.stream.ofTurn(turnId);
  const end = events.find((event) => event.type === 'turn.completed');
  const started = events.find((event) => event.type === 'turn.started');
  const reported = events.filter((event) => event.type === 'turn.model').at(-1)?.reportedModel;
  const tools = events.flatMap((event) => (event.type === 'tool.requested' ? [event.tool] : []));
  if (!end?.cost || !started) throw new Error(`${what}: the turn says nothing about its use`);
  turns.push({ what, id: turnId, cost: end.cost });
  note(
    `${what}, turn ${turnId}: ${seconds} s, mode ${String(started.permissionMode)}, chosen model ` +
      `${String(started.model)}, effort ${String(started.reasoningEffort)}, reported ${String(reported)}, ` +
      `tools [${tools.join(', ')}], ${String(approvals.length)} questions, denied ${JSON.stringify(end.denied)}`,
  );
  report(`  ${JSON.stringify(end.cost)}`);
  report(`  ${JSON.stringify(answer.slice(0, 300))}`);
  return { answer, approvals, tools, cost: end.cost, started };
}
const say = async (what: string, body: string, change?: TurnChange, decision?: 'allow' | 'deny') =>
  finish(what, await conversation().send(body, change), decision);

/** Whether files are in the directory where the agent works, asked without the agent. */
async function present(...files: string[]): Promise<string[]> {
  const list = files.map((file) => `test -e ${file} && echo "is-here:${file}"`).join('; ');
  const shown = await inTerminal(conversation(), `echo; ${list}; true`);
  return [...shown.matchAll(/^is-here:(\S+?)\r?$/gm)].map(([, file]) => file ?? '');
}

async function connect(target: ComputeKind): Promise<void> {
  const values = providers[target]?.();
  if (!values) throw new Error(`unknown provider ${target}`);
  const name = `features ${target} ${harness}`;
  const path = `${ORG}/provider-profiles`;
  const known = (await person.get(path, ProviderProfileList)).items.find((item) => item.name === name);
  const { id } = known
    ? await person.post(`${path}/${known.id}/versions`, ProviderProfileDetail, values)
    : await person.post(path, ProviderProfileDetail, { kind: target, name, ...values });
  profiles.set(target, id);
  const [checked] = (await person.post(`${path}/${id}/validate`, ProviderProfileDetail, {})).versions;
  note(`profile ${name} ${id}, version ${String(checked?.version)}: ${JSON.stringify(checked?.validation)}`);
  expect(checked?.validation).toMatchObject({ state: 'valid', problems: [] });
  await person.post(`${path}/${id}/enable`, ProviderProfileDetail, {});
}

async function move(target: ComputeKind): Promise<void> {
  const talk = conversation();
  const generation = (await machine())?.generation;
  const before = talk.stream.all('session.moved').length;
  const input = { providerProfileId: profiles.get(target) };
  expect(await person.post(`${talk.path}/move`, Session, input)).toMatchObject({
    provider: { kind: target },
  });
  note(`moved to ${target}`);
  await until('the event of the move', 30, () => talk.stream.all('session.moved').length > before);
  expect(talk.stream.all('session.moved').at(-1)).toMatchObject({ to: { kind: target } });
  await machineToBeGone();
  note(`machine ${String(generation)} is destroyed`);
  // Somebody can look at both providers now: nothing may run until the next message.
  await sleep(45_000);
  expect(await machine()).toMatchObject({ generation, status: 'destroyed' });
  note('now the next message');
}

beforeAll(async () => {
  person = await Browser.signInAs(required('HOSTED_USER'), required('HOSTED_PASSWORD'));
});

// Whatever happened, the machine must go, and nobody may start another.
afterAll(async () => {
  if (session) {
    session.stream.close();
    if ((await session.session()).status === 'open') await session.end();
    await machineToBeGone().then(
      () => {
        note('the session ended and its machine is destroyed');
      },
      (error: unknown) => {
        note(`THE MACHINE MAY STILL EXIST: ${String(error)}`);
      },
    );
  }
  for (const id of profiles.values()) {
    const { name, disabled } = await person.post(
      `${ORG}/provider-profiles/${id}/disable`,
      ProviderProfileDetail,
    );
    note(`profile ${name} disabled: ${String(disabled)}`);
  }
  if (account) {
    const removed = await person.refusal(`${ORG}/harness-accounts/${account.id}`, { method: 'DELETE' });
    note(`harness account ${account.label} removed: ${removed}`);
  }
});

describe(`${harness} on ${kind}`, () => {
  it('connects the providers', async () => {
    for (const target of new Set([kind, ...(MOVE_TO ? [MOVE_TO] : [])])) await connect(target);
  });

  it('clones a public repository and runs commands without asking, which is the default', async () => {
    account = await person.post(`${ORG}/harness-accounts`, HarnessAccountView, {
      harness,
      mode: 'subscription_stored',
      scope: 'personal',
      label: `features ${String(randomInt(1_000_000))}`,
      credential: login(),
    });
    session = await Conversation.start(
      person,
      `Remember the code word ${WORD}. Run \`cat README && date > auto.txt\` in your shell and reply with the ` +
        `first line of its output only.`,
      {
        harness,
        harnessAccountId: account.id,
        providerProfileId: profiles.get(kind),
        repository: { host: 'github', url: REPOSITORY },
        title: `Features: ${harness} on ${kind}`,
        idleTimeoutSeconds: 600,
        maxLifetimeSeconds: 2_400,
        keepOpen: true,
      },
    );
    note(`session ${session.id}`);
    const { answer, approvals, started } = await finish('auto', await session.firstTurn());
    expect(answer).toContain('Hello World');
    expect(approvals).toEqual([]);
    expect(started.permissionMode).toBe('auto');
    const steps = session.stream.all('repository.status');
    note(`repository: ${JSON.stringify(steps.map(({ change, seconds }) => ({ change, seconds })))}`);
    expect(steps.map(({ change }) => change).slice(0, 2)).toEqual(['cloning', 'cloned']);
    expect((await session.session()).repository).toMatchObject({ status: 'ready', problem: null });
    expect(await present('README', 'auto.txt')).toEqual(['README', 'auto.txt']);
  });

  it('asks before the same kind of command in the mode "ask"', async () => {
    const { approvals } = await say(
      'ask',
      'Run `date > asked.txt` in your shell, then reply "ok" only.',
      { permissionMode: 'ask' },
      'allow',
    );
    expect(approvals.length).toBeGreaterThan(0);
    expect(await present('asked.txt')).toEqual(['asked.txt']);
  });

  it.runIf(harness === 'claude-code')('only plans in the mode "plan"', async () => {
    const { answer } = await say(
      'plan',
      'Create the file planned.txt with the word hi in it. Keep any plan to one sentence.',
      { permissionMode: 'plan' },
      'deny',
    );
    expect(answer).not.toBe('');
    expect(await present('README', 'planned.txt')).toEqual(['README']);
  });

  it('uses another model, and records what the CLI says it was', async () => {
    const { model, reported } = OTHER_MODEL;
    await say('other model', 'Reply "ok" only.', { permissionMode: 'auto', model, reasoningEffort: null });
    const last = turns.at(-1)?.id;
    const event = conversation()
      .stream.all('turn.model')
      .findLast(({ turnId }) => turnId === last);
    expect(event?.reportedModel).toMatch(reported);
  });

  it('takes another effort', async () => {
    const { started } = await say('effort', 'Reply "ok" only.', { reasoningEffort: 'low' });
    expect(started).toMatchObject({ model: OTHER_MODEL.model, reasoningEffort: 'low' });
  });

  it('shows the tokens of each turn and the limits of the plan, and no money', async () => {
    const usage = await person.get(`${conversation().path}/usage`, SessionUsage);
    report(`session: ${JSON.stringify(usage)}`);
    const sum = (key: 'outputTokens' | 'inputTokens' | 'cacheReadTokens') =>
      turns.reduce((total, { cost }) => total + cost[key], 0);
    // Turns that counted the ones before them again would make this fail, or the sizes below.
    expect(usage.total).toMatchObject({
      outputTokens: sum('outputTokens'),
      inputTokens: sum('inputTokens'),
      cacheReadTokens: sum('cacheReadTokens'),
      costMicros: 0,
      turns: turns.length,
    });
    for (const { cost } of turns) expect(cost.billed).toBe(false);
    const { cost: last } = turns.at(-1) ?? {};
    expect(last?.outputTokens).toBeGreaterThan(0);
    expect(last?.outputTokens).toBeLessThan(sum('outputTokens') / 2);

    const { items } = await person.get(`${ORG}/harness-accounts/limits`, page(AccountLimits));
    const limits = items.find((item) => item.account.id === account?.id);
    report(`limits: ${JSON.stringify(limits)}`);
    report(`in the session: ${JSON.stringify(conversation().stream.all('turn.limits').at(-1)?.limits)}`);
    expect(limits?.windows.map(({ minutes }) => minutes)).toEqual(expect.arrayContaining([300, 10_080]));
    if (harness === 'codex') expect(limits?.plan).toEqual(expect.any(String));
    const asked = await person.post(
      `${ORG}/harness-accounts/${account?.id ?? ''}/limits/refresh`,
      RefreshedLimits,
    );
    report(`asked for now: ${JSON.stringify(asked)}`);
    expect(asked.outcome).toBe(harness === 'codex' ? 'live' : 'unsupported');

    const { tokens } = await person.get(`${ORG}/usage?groupBy=model`, UsageReport);
    report(
      `by model: ${JSON.stringify(tokens.rows)}, without a price: ${JSON.stringify(tokens.unpricedModels)}`,
    );
    expect(tokens.rows.length).toBeGreaterThan(0);
    expect(tokens.total.costMicros).toBe(0);
  });

  it.runIf(MOVE_TO !== '')('moves to another provider and back, with its conversation only', async () => {
    if (MOVE_TO === '') return;
    expect(await present('auto.txt')).toEqual(['auto.txt']);
    const question = 'Without any tools: which code word did I ask you to remember? Reply with it only.';
    for (const next of [MOVE_TO, kind]) {
      await move(next);
      const { answer } = await say(`first turn on ${next}`, question);
      expect(answer).toContain(WORD);
      expect((await conversation().session()).provider).toMatchObject({ kind: next });
      expect(await present('README', 'auto.txt')).toEqual(['README']);
      const clone = conversation().stream.all('repository.status').at(-1);
      note(
        `machine ${String((await machine())?.generation)}, ${String(clone?.change)} in ${String(clone?.seconds)} s`,
      );
    }
    const { items } = await person.get(`${ORG}/audit?limit=100`, page(AuditEntry));
    const moves = items.filter(
      ({ action, targetId }) => action === 'session.move' && targetId === conversation().id,
    );
    expect(moves).toHaveLength(2);
  });

  it('never shows a credential to the browser', () => {
    const values = [...profiles.keys()].flatMap(
      (target) => Object.values(providers[target]?.().credentials ?? {}) as string[],
    );
    for (const value of [...values, login()]) {
      expect(person.received.some((text) => text.includes(value))).toBe(false);
    }
  });
});
