import { enqueueJob } from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  resetSessions,
  type TestTenant,
} from '@yoke/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyMachineEvent, withMachine } from './controller/transitions.ts';
import { BOOT_SECONDS, Harness, IDLE_SECONDS, LIFETIME_SECONDS } from './test-support.ts';

let db: MigratedDatabase;
let acme: TestTenant;
beforeAll(async () => {
  db = await createMigratedDatabase();
  ({ acme } = await loadTenants(db.owner));
});
afterAll(() => db.drop());
beforeEach(() => resetSessions(db.owner));

/** What the api writes when somebody asks for the machine. */
const ask = (h: Harness, sessionId: string, startAfter: number | null = null) =>
  h.in((trx) =>
    enqueueJob(trx, acme, {
      kind: 'session.wake',
      key: `${sessionId}:${startAfter === null ? 'wake' : `start${String(startAfter)}`}`,
      payload: { sessionId, startAfter },
      runAt: h.clock.now(),
    }),
  );
async function pausedSession(h: Harness): Promise<string> {
  const { sessionId } = await h.runningSession();
  h.clock.advance(IDLE_SECONDS);
  await h.tick();
  expect((await h.machine(sessionId)).status).toBe('paused');
  return sessionId;
}
async function goneSession(h: Harness): Promise<string> {
  const { sessionId } = await h.runningSession();
  h.clock.advance(LIFETIME_SECONDS);
  await h.tick();
  expect((await h.machine(sessionId)).status).toBe('destroyed');
  return sessionId;
}

describe('waking a paused machine', () => {
  it('resumes the same one without a turn, once', async () => {
    const h = new Harness(db.app, acme);
    const sessionId = await pausedSession(h);
    await ask(h, sessionId);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'resuming', generation: 1 });
    expect((await h.connect(sessionId)).status).toBe('running');
    expect(h.calls('resume')).toBe(1);
    expect(await h.audit('machine.resumed')).toMatchObject([{ reason: 'user' }]);
  });

  it('does it once when a message comes at the same time', async () => {
    const h = new Harness(db.app, acme);
    const sessionId = await pausedSession(h);
    await ask(h, sessionId);
    const turnId = await h.message(sessionId);
    await h.drain();
    await h.connect(sessionId);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'running', generation: 1 });
    expect(await h.audit('machine.resumed')).toHaveLength(1);
    expect((await h.turn(turnId)).status).toBe('queued');
    expect(h.calls('create')).toBe(1);
  });

  it('waits for a pause that has begun, and wakes it then', async () => {
    const h = new Harness(db.app, acme);
    const { sessionId, machine } = await h.runningSession();
    await withMachine(h.deps, acme, machine.id, (trx, current) =>
      applyMachineEvent(trx, h.deps, acme, current, 'idle_deadline'),
    );
    await ask(h, sessionId);
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('pausing');
    await withMachine(h.deps, acme, machine.id, (trx, current) =>
      applyMachineEvent(trx, h.deps, acme, current, 'paused'),
    );
    h.clock.advance(30);
    await h.drain();
    expect((await h.machine(sessionId)).status).toBe('resuming');
  });

  it('gives up after the boot timeout, without another try', async () => {
    const h = new Harness(db.app, acme);
    const sessionId = await pausedSession(h);
    await ask(h, sessionId);
    await h.drain();
    h.clock.advance(BOOT_SECONDS);
    await h.drain();
    h.clock.advance(BOOT_SECONDS);
    await h.tick({ silent: true });
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', generation: 1 });
  });
});

describe('starting a new machine', () => {
  it('makes one where the last is gone, but only when that was asked for', async () => {
    const h = new Harness(db.app, acme);
    const sessionId = await goneSession(h);
    await ask(h, sessionId);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ generation: 1 });
    await ask(h, sessionId, 1);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 2 });
    expect((await h.connect(sessionId)).status).toBe('running');
  });

  it('makes no third when the request is repeated after the second ended', async () => {
    const h = new Harness(db.app, acme);
    const sessionId = await goneSession(h);
    await ask(h, sessionId, 1);
    await h.drain();
    await h.connect(sessionId);
    h.clock.advance(LIFETIME_SECONDS);
    await h.tick();
    await ask(h, sessionId, 1);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'destroyed', generation: 2 });
  });

  it('works where the provider cannot pause', async () => {
    const h = new Harness(db.app, acme, { capabilities: { pause: 'none' } });
    const { sessionId } = await h.runningSession();
    h.clock.advance(IDLE_SECONDS);
    await h.tick();
    expect((await h.machine(sessionId)).status).toBe('destroyed');
    await ask(h, sessionId, 1);
    await h.drain();
    expect(await h.machine(sessionId)).toMatchObject({ status: 'booting', generation: 2 });
  });
});

it('pauses a machine that a person paused, and says so in the audit log', async () => {
  const h = new Harness(db.app, acme);
  const { sessionId, machine } = await h.runningSession();
  await withMachine(h.deps, acme, machine.id, (trx, current) =>
    applyMachineEvent(trx, h.deps, acme, current, 'pause'),
  );
  await h.in((trx) =>
    enqueueJob(trx, acme, {
      kind: 'vm.pause',
      key: machine.id,
      payload: { machineId: machine.id, reason: 'user' },
      runAt: h.clock.now(),
    }),
  );
  await h.drain();
  expect((await h.machine(sessionId)).status).toBe('paused');
  expect(h.calls('pause')).toBe(1);
  expect(await h.audit('machine.paused')).toMatchObject([{ reason: 'user' }]);
});
