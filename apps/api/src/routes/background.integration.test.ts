import type { Activity, ActivityOutput, BackgroundProcess, Session } from '@yoke/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, notifyMachine, RawRuntime, startRuntime } from '../testing/runtime.ts';
import { knownProcesses } from './background.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
let member2: TestBrowser;
const cleanups: (() => Promise<unknown>)[] = [];
beforeAll(async () => {
  api = await startTestApi();
  [admin, member, member2] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
    api.browser('member2@example.test'),
  ]);
});
afterAll(() => api.close());
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const at = (session: Pick<Session, 'id'>, rest: string) => `/api/v1/orgs/acme/sessions/${session.id}/${rest}`;

/** A session of the member with a command that really runs. */
async function start(command: string) {
  const session = await api.createSession(member);
  const { machine, token } = await bootMachine(api, session.id);
  const { stop } = await startRuntime(api, token);
  cleanups.push(stop);
  const line = JSON.stringify({ command, seconds: 1, real: true });
  const { turnId } = await api.post(member, session.id, `/background ${line}`);
  await notifyMachine(api, machine);
  const activity = async () => {
    const row = await api.db.owner
      .selectFrom('session_activities')
      .select('activity')
      .where('turn_id', '=', turnId)
      .executeTakeFirst();
    return row?.activity;
  };
  await until(async () => (await activity())?.status === 'running', 'the command to run');
  return { session, turnId, activity };
}

describe('what runs in the background', () => {
  it('is read from the machine by everybody who may read the session', async () => {
    const { session, turnId } = await start('echo ready; sleep 60; true');
    const output = (browser: TestBrowser, id = 'command-1', query = '') =>
      browser.get<ActivityOutput>(at(session, `turns/${turnId}/activities/${id}/output${query}`));
    await until(async () => (await output(member)).body.text === 'ready\n', 'the output');
    expect(await output(member, 'command-1', '?bytes=3')).toMatchObject({
      status: 200,
      body: { text: 'dy\n', bytes: 6 },
    });
    expect((await output(admin)).status).toBe(200);
    expect((await output(member2)).status).toBe(404);
    expect((await output(member, 'command-9')).status).toBe(404);
    expect((await output(member, 'command-1', '?bytes=99999999')).status).toBe(400);
  });

  it('has the last lines also when the turn ended with the command, as with a stop of everything', async () => {
    const { session, turnId } = await start('echo ready; sleep 62; true');
    const output = (query = '') =>
      member.get<ActivityOutput>(at(session, `turns/${turnId}/activities/command-1/output${query}`));
    await until(async () => (await output()).body.text === 'ready\n', 'the output');
    expect((await member.post(at(session, `turns/${turnId}/activities/stop`))).status).toBe(202);
    await until(async () => {
      const row = await api.db.owner
        .selectFrom('turns')
        .select('ended_at')
        .where('id', '=', turnId)
        .executeTakeFirst();
      return Boolean(row?.ended_at);
    }, 'the turn to end');
    expect(await output()).toMatchObject({ status: 200, body: { text: 'ready\n', bytes: 6 } });
    expect(await output('?bytes=3')).toMatchObject({ status: 200, body: { text: 'dy\n', bytes: 6 } });
  });

  it('is listed by the machine, and ended by the owner alone', async () => {
    const { session, turnId, activity } = await start('sleep 61; true');
    const list = async (browser = member) =>
      (await browser.get<{ items: BackgroundProcess[] }>(at(session, 'processes'))).body.items;
    // What is younger can still be a step of the agent.
    await until(async () => (await list()).length === 1, 'the machine to list it');
    const [process] = await list(admin);
    expect(process).toMatchObject({ command: 'sleep 61; true', activity: { turnId, id: 'command-1' } });
    const stop = (browser: TestBrowser) => browser.post(at(session, `processes/${process?.id ?? ''}/stop`));
    expect((await stop(admin)).status).toBe(403);
    expect((await stop(member2)).status).toBe(404);
    expect((await stop(member)).status).toBe(204);
    await until(async () => (await activity())?.status !== 'running', 'the harness to notice');
    // It can also end by itself, or with its activity, just before somebody ends it.
    expect((await stop(member)).status).toBe(204);
    const audited = (await api.audit()).filter(({ action }) => action === 'process.stop');
    expect(audited[0]?.detail).toEqual({ processId: process?.id });
  });

  it('is asked for again when the machine connects anew, and nothing is ended twice', async () => {
    const session = await api.createSession(member);
    const { token } = await bootMachine(api, session.id);
    const before = await RawRuntime.connect(api, token, { workspace: 2 });
    const { resumeToken } = await before.next('welcome');
    const listed = member.get(at(session, 'processes'));
    // As right after a pause: the questions go into a connection that no longer leads anywhere.
    const lost = await before.next('workspace.request');
    const ending = member.post(at(session, 'processes/1-1/stop'));
    await before.next('workspace.request', 2);
    const after = await RawRuntime.connect(api, resumeToken, { workspace: 2 });
    cleanups.push(async () => {
      after.drop();
      await Promise.resolve();
    });
    const again = await after.next('workspace.request');
    expect(again).toMatchObject({ requestId: lost.requestId, task: { kind: 'processes' } });
    after.send({
      ...{ type: 'workspace.result', requestId: again.requestId },
      outcome: { ok: true, answer: { kind: 'processes', processes: [] } },
    });
    expect(await listed).toMatchObject({ status: 200, body: { items: [] } });
    expect(after.all('workspace.request')).toHaveLength(1);
    const { requestId } = await before.next('workspace.request', 2);
    after.send({
      ...{ type: 'workspace.result', requestId },
      outcome: { ok: true, answer: { kind: 'end_process' } },
    });
    expect((await ending).status).toBe(204);
  });

  it('is not asked of a machine that does not run, or does not know the question', async () => {
    const session = await api.createSession(member);
    expect(await member.get(at(session, 'processes'))).toMatchObject({
      ...{ status: 409, body: { error: { code: 'machine_not_running' } } },
    });
    const { token } = await bootMachine(api, session.id);
    const old = await RawRuntime.connect(api, token);
    cleanups.push(async () => {
      old.drop();
      await Promise.resolve();
    });
    await until(
      async () => (await member.get(at(session, 'processes'))).status === 422,
      'the old runtime to be known',
    );
  });
});

it('tells which process is which activity, also with the same command twice', () => {
  const process = (id: string, command: string, second: number) => ({
    ...{ id, command, cwd: null, cpuPercent: 0, memoryBytes: 1, ports: [] },
    startedAt: new Date(Date.UTC(2027, 0, 1, 12, 0, second)).toISOString(),
  });
  const activity = (id: string, title: string, second: number, change: Partial<Activity> = {}): Activity => ({
    ...{ id, turnId: '0193f3a0-0000-7000-8000-000000000001', kind: 'background_command', title },
    ...{ detail: null, callId: null, parentId: null, stoppable: true, reports: 'progress' },
    ...{ status: 'running', ending: null, exitCode: null, result: null, stopping: false, endedAt: null },
    startedAt: new Date(Date.UTC(2027, 0, 1, 12, 0, second)).toISOString(),
    ...change,
  });
  const attached = { attached: true };
  const known = knownProcesses(
    [
      process('1-1', 'pnpm dev', 1),
      { ...process('2-2', 'pnpm dev', 30), ...attached },
      process('3-3', 'pnpm test', 31),
      { ...process('4-4', 'a step of a subagent', 32), ...attached },
    ],
    [
      activity('a', 'Serve it', 31, { detail: 'pnpm dev' }),
      activity('b', 'pnpm test', 31, { status: 'completed' }),
    ],
  );
  expect(known.map(({ id, activity }) => [id, activity?.id ?? null])).toEqual([
    ['1-1', null],
    ['2-2', 'a'],
    ['3-3', null],
  ]);
});
