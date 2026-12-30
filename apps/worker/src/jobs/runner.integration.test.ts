import { type ClaimedJob, enqueueSystemJob } from '@yoke/db';
import { createMigratedDatabase, type MigratedDatabase, resetSessions } from '@yoke/db/testing';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../test-support.ts';
import { DONE, type JobHandler, JobRunner } from './runner.ts';

let db: MigratedDatabase;
beforeAll(async () => {
  db = await createMigratedDatabase();
});
afterAll(() => db.drop());

describe('job runner', () => {
  let clock: FakeClock;
  beforeEach(async () => {
    await resetSessions(db.owner);
    clock = new FakeClock();
  });
  const add = (key: string, kind = 'test.run') =>
    enqueueSystemJob(db.app, { kind, key, payload: {}, runAt: clock.now() });
  const runner = (handler: JobHandler, options: { concurrency?: number; leaseSeconds?: number } = {}) =>
    new JobRunner({
      db: db.app,
      clock,
      log: pino({ level: 'silent' }),
      workerId: 'w1',
      handlers: { 'test.run': handler },
      concurrency: options.concurrency ?? 5,
      leaseSeconds: options.leaseSeconds ?? 60,
    });
  const row = () => db.owner.selectFrom('jobs').selectAll().executeTakeFirstOrThrow();
  const gate = () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, opened };
  };

  it('runs no more jobs at once than it may', async () => {
    for (const key of ['a', 'b', 'c']) await add(key);
    const { open, opened } = gate();
    const started: string[] = [];
    const run = async ({ key }: ClaimedJob) => {
      started.push(key);
      await opened;
      return DONE;
    };
    const jobs = runner({ run, maxAttempts: 1 }, { concurrency: 2 });
    expect(await jobs.tick()).toBe(2);
    expect(await jobs.tick()).toBe(0);
    open();
    await jobs.settled();
    expect(await jobs.tick()).toBe(1);
    await jobs.settled();
    expect(started.sort()).toEqual(['a', 'b', 'c']);
  });

  it('retries with a delay, then gives up, records why and cleans up', async () => {
    await add('a');
    const gaveUp: string[] = [];
    const jobs = runner({
      run: () => Promise.reject(new Error('boom')),
      maxAttempts: 2,
      onGiveUp: (_job, error) => {
        gaveUp.push(error);
        return Promise.resolve();
      },
    });
    await jobs.tick();
    await jobs.settled();
    expect(await jobs.tick()).toBe(0);
    expect(gaveUp).toEqual([]);
    clock.advance(5);
    expect(await jobs.tick()).toBe(1);
    await jobs.settled();
    expect(gaveUp).toEqual(['boom']);
    expect(await row()).toMatchObject({ finished_at: clock.now(), last_error: 'Error: boom', attempts: 2 });
  });

  it('does not count waiting as an attempt', async () => {
    await add('a');
    let waits = 0;
    const jobs = runner({
      run: () => {
        if (waits++ >= 5) return Promise.resolve(DONE);
        return Promise.resolve({ status: 'defer', reason: 'waiting', runAt: clock.now() });
      },
      maxAttempts: 1,
    });
    while ((await jobs.tick()) > 0) await jobs.settled();
    expect(waits).toBe(6);
    expect(await row()).toMatchObject({ finished_at: clock.now(), last_error: null, attempts: 1 });
  });

  it('gives up a job of an unknown kind', async () => {
    await add('a', 'test.unknown');
    const jobs = runner({ run: () => Promise.resolve(DONE), maxAttempts: 1 });
    await jobs.tick();
    await jobs.settled();
    expect((await row()).last_error).toContain('no handler');
  });

  it('keeps its lease while the handler runs', async () => {
    await add('a');
    const { open, opened } = gate();
    const run = async () => {
      await opened;
      return DONE;
    };
    const jobs = runner({ run, maxAttempts: 1 }, { leaseSeconds: 1 });
    await jobs.tick();
    clock.advance(10);
    await expect.poll(async () => (await row()).leased_until).toEqual(new Date(clock.now().getTime() + 1000));
    open();
    await jobs.settled();
    expect((await row()).finished_at).not.toBeNull();
  });

  it('hands back what does not finish before it stops, and claims nothing more', async () => {
    await add('a');
    const { open, opened } = gate();
    const run = async () => {
      await opened;
      return DONE;
    };
    const jobs = runner({ run, maxAttempts: 1 });
    await jobs.tick();
    await jobs.stop(20);
    expect(await row()).toMatchObject({ leased_by: null, finished_at: null, attempts: 0 });
    expect(await jobs.tick()).toBe(0);
    open();
    await jobs.settled();
    // The late result does not count: the job is someone else's now.
    expect((await row()).finished_at).toBeNull();
  });
});
