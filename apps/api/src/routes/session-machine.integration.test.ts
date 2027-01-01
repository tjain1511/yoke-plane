import { randomUUID } from 'node:crypto';
import type { CreatedApiToken, Session } from '@yoke/contracts';
import type { Machine } from '@yoke/db';
import { resetSessions } from '@yoke/db/testing';
import type { MachineEvent } from '@yoke/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startTestApi, type TestApi, type TestBrowser, until } from '../testing/api.ts';
import { bootMachine, currentMachine, moveMachine, RawRuntime } from '../testing/runtime.ts';

const ORG = '/api/v1/orgs/acme';
const PAUSED: MachineEvent[] = ['runtime_connected', 'idle_deadline', 'paused'];

let api: TestApi;
let admin: TestBrowser;
let member: TestBrowser;
beforeAll(async () => {
  api = await startTestApi();
  [admin, member] = await Promise.all([
    api.browser('admin@example.test'),
    api.browser('member@example.test'),
  ]);
});
afterAll(() => api.close());
beforeEach(async () => {
  await resetSessions(api.db.owner);
  await api.db.owner.deleteFrom('settings_values').execute();
  await profile({ disabled: false, pause: 'memory' });
});

type Ref = Pick<Session, 'id'>;
const pathOf = ({ id }: Ref) => `${ORG}/sessions/${id}`;
const wake = <T = Session>(browser: TestBrowser, session: Ref, body: object = {}, key?: string) =>
  browser.post<T>(`${pathOf(session)}/machine/wake`, body, key);
const pause = <T = Session>(browser: TestBrowser, session: Ref) =>
  browser.call<T>('POST', `${pathOf(session)}/machine/pause`);
const said = ({ status, body }: { status: number; body: unknown }) =>
  `${String(status)} ${(body as { error?: { code: string } }).error?.code ?? 'ok'}`;

const jobs = (kind: 'session.wake' | 'vm.pause') =>
  api.db.owner.selectFrom('jobs').select(['key', 'payload']).where('kind', '=', kind).execute();
const setRule = async (key: string, value: unknown) => {
  const body = { scope: 'organization', changes: [{ key, value }] };
  expect((await admin.call('PUT', `${ORG}/settings`, body)).status).toBe(200);
};
async function profile({ disabled, pause: keeps }: { disabled?: boolean; pause?: string }) {
  if (disabled !== undefined) {
    await api.db.owner
      .updateTable('provider_profiles')
      .set({ disabled_at: disabled ? api.clock.now() : null })
      .where('id', '=', api.acme.profileId)
      .execute();
  }
  if (keeps !== undefined) {
    const capabilities = JSON.stringify({ isolation: 'process', harnesses: null, pause: keeps });
    await api.db.owner
      .updateTable('provider_profile_versions')
      .set({ capabilities })
      .where('profile_id', '=', api.acme.profileId)
      .execute();
  }
}
async function sessionWith(...events: MachineEvent[]): Promise<{ session: Session; machine: Machine }> {
  const session = await api.createSession(member);
  const { machine } = await bootMachine(api, session.id);
  return { session, machine: await moveMachine(api, machine, events) };
}
const audited = async (action: string) => (await api.audit()).filter((entry) => entry.action === action);

describe('waking a machine', () => {
  it('asks the worker once for one Idempotency-Key, and counts as activity', async () => {
    const { session, machine } = await sessionWith(...PAUSED);
    api.clock.advance(60);
    const before = (await audited('machine.wake')).length;
    const key = randomUUID();
    const [first, second] = await Promise.all([
      wake(member, session, {}, key),
      wake(member, session, {}, key),
    ]);
    expect([first.status, second.status]).toEqual([202, 202]);
    expect(second.body).toEqual(first.body);
    expect(first.body).toMatchObject({
      lastActivityAt: api.clock.now().toISOString(),
      machine: { status: 'paused' },
    });
    expect(await jobs('session.wake')).toMatchObject([
      { key: `${session.id}:wake1`, payload: { sessionId: session.id, startAfter: null } },
    ]);
    // Somebody else who presses the button does not ask for it twice.
    expect((await wake(member, session)).status).toBe(202);
    expect(await jobs('session.wake')).toHaveLength(1);
    expect((await audited('machine.wake')).slice(before)).toMatchObject([
      { outcome: 'ok', detail: { machineId: machine.id, generation: 1 } },
      { outcome: 'ok' },
    ]);
    expect(said(await member.call('POST', `${pathOf(session)}/machine/wake`, {}))).toBe(
      '400 idempotency_key_required',
    );
  });

  it('has nothing to do for one that runs, and no message is written', async () => {
    const { session } = await sessionWith('runtime_connected');
    expect(said(await wake(member, session))).toBe('202 ok');
    expect(await jobs('session.wake')).toEqual([]);
    const { body } = await member.get<{ items: unknown[] }>(`${pathOf(session)}/messages`);
    expect(body.items).toEqual([]);
  });

  it('starts a new one only when that was asked for', async () => {
    const { session, machine } = await sessionWith('runtime_connected', 'end', 'gone');
    expect(said(await wake(member, session))).toBe('409 machine_gone');
    expect(await jobs('session.wake')).toEqual([]);
    expect(said(await wake(member, session, { startNew: true }))).toBe('202 ok');
    expect(await jobs('session.wake')).toMatchObject([{ payload: { startAfter: machine.generation } }]);

    const fresh = await api.createSession(member);
    expect(said(await wake(member, fresh))).toBe('409 machine_gone');
    expect(said(await wake(member, fresh, { startNew: true }))).toBe('202 ok');
  });

  it('is refused by the rules for a message that needs the machine', async () => {
    const paused = await sessionWith(...PAUSED);
    const gone = await sessionWith('runtime_connected', 'end', 'gone');
    const anew = () => wake(member, gone.session, { startNew: true });

    await setRule('budget.monthlyMachineHours', 0);
    expect(said(await wake(member, paused.session))).toBe('429 budget_exceeded');
    expect(said(await anew())).toBe('429 budget_exceeded');
    await setRule('budget.monthlyMachineHours', null);
    await setRule('quota.maxConcurrentSessionsPerUser', 1);
    expect(said(await anew())).toBe('429 quota_exceeded');
    await setRule('quota.maxConcurrentSessionsPerUser', null);
    await profile({ disabled: true });
    expect(said(await anew())).toBe('422 provider_incompatible');
    // Its files are there, and a message would wake it too.
    expect(said(await wake(member, paused.session))).toBe('202 ok');

    await member.call('PATCH', pathOf(gone.session), { status: 'archived' });
    expect(said(await anew())).toBe('409 session_closed');
  });

  it('gives a machine its whole idle time once its runtime is there', async () => {
    const session = await api.createSession(member);
    const { token } = await bootMachine(api, session.id);
    api.clock.advance(120);
    const runtime = await RawRuntime.connect(api, token);
    await until(async () => (await currentMachine(api, session.id)).status === 'running', 'it to run');
    const { idleDeadlineAt } = await currentMachine(api, session.id);
    const { idleTimeoutSeconds } = session.effective;
    expect(idleDeadlineAt.getTime()).toBeGreaterThanOrEqual(
      api.clock.now().getTime() + idleTimeoutSeconds * 1000,
    );
    runtime.drop();
  });
});

describe('pausing a machine now', () => {
  it('tells everybody and leaves the provider to the worker', async () => {
    const { session, machine } = await sessionWith('runtime_connected');
    expect(session.provider?.canPause).toBe(true);
    const answer = await pause(member, session);
    expect(answer).toMatchObject({ status: 202, body: { machine: { status: 'pausing' } } });
    expect(said(await pause(member, session))).toBe('202 ok');
    expect(await jobs('vm.pause')).toMatchObject([
      { key: machine.id, payload: { machineId: machine.id, reason: 'user' } },
    ]);
    const events = await api.db.owner
      .selectFrom('events')
      .select('payload')
      .where('session_id', '=', session.id)
      .orderBy('seq')
      .execute();
    expect(events.at(-1)?.payload).toMatchObject({ type: 'machine.status', machine: { status: 'pausing' } });
    expect((await audited('machine.pause')).at(-1)?.detail).toMatchObject({ machineId: machine.id });
  });

  it('is refused while something runs, and where it would destroy the machine', async () => {
    const { session, machine } = await sessionWith('runtime_connected');
    const { turnId } = await api.post(member, session.id, 'hello');
    expect(said(await pause(member, session))).toBe('409 session_busy');
    await member.post(`${pathOf(session)}/turns/${turnId}/interrupt`);
    await profile({ pause: 'none' });
    expect(said(await pause(member, session))).toBe('422 not_supported_by_machine');
    await profile({ pause: 'memory' });
    await moveMachine(api, machine, ['end', 'gone']);
    expect(said(await pause(member, session))).toBe('409 machine_not_running');
  });
});

describe('who may do either', () => {
  it('is who may send messages to the session', async () => {
    const { session } = await sessionWith(...PAUSED);
    const [viewer, foreign] = await Promise.all([
      api.browser('viewer@example.test'),
      api.browser('member2@example.test'),
    ]);
    for (const ask of [wake, pause]) {
      expect(said(await ask(admin, session))).toBe('403 forbidden');
      expect(said(await ask(viewer, session))).toBe('403 forbidden');
      expect(said(await ask(foreign, session))).toBe('404 not_found');
    }
    expect(await jobs('session.wake')).toEqual([]);
  });

  it('includes a token with the scope for messages, and no other', async () => {
    const token = async (scopes: string[]) => {
      const input = { name: `${scopes.join()} ${randomUUID()}`, role: 'member', scopes };
      const { body } = await admin.post<CreatedApiToken>(`${ORG}/tokens`, input);
      return api.program(body.token);
    };
    const writer = await token(['session.create', 'session.message']);
    const reader = await token(['session.create', 'session.read_own', 'session.end']);
    const session = await api.createSession(writer);
    expect(said(await wake(reader, session, { startNew: true }))).toBe('403 forbidden');
    expect(said(await wake(writer, session, { startNew: true }))).toBe('202 ok');
  });
});
