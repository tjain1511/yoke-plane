import { expect, it } from 'vitest';
import { DESTROY_DELAY, SECRET, until } from '../support/settings.ts';
import { localMachines, query, tablesContaining } from '../support/stack.ts';

it('leaves no session open, no machine alive and nothing on the worker (R4, R24)', async () => {
  const sessions = await query<{ status: string }>('select status from sessions');
  expect(sessions.length).toBeGreaterThan(10);
  expect(sessions.filter(({ status }) => !['archived', 'deleted'].includes(status))).toEqual([]);

  const live = () =>
    query("select machine_key, status, failure from session_vms where status not in ('destroyed', 'failed')");
  // The last sessions were ended a moment ago.
  await until('every machine to be destroyed', DESTROY_DELAY, async () => (await live()).length === 0).catch(
    () => undefined,
  );
  expect(await live()).toEqual([]);
  expect([...(await localMachines())]).toEqual([]);

  // No machine was given up by the platform, and none had to be cleaned up as an orphan.
  expect(await query('select machine_key, failure from session_vms where failure is not null')).toEqual([]);
  expect(
    // One scenario ends a sign-in to AWS and goes on without it.
    await query(`select action, detail from audit_log
      where (action like 'cleanup.%' or outcome = 'failed')
        and not (action = 'secret_source.resolve' and detail->>'reason' = 'its AWS sign-in has expired')`),
  ).toEqual([]);
  expect(
    // Two scenarios ask for a failure: with `/fail boom`, and with `/limit`.
    await query(`select id, status, error from turns
      where status not in ('completed', 'interrupted') and error is distinct from 'boom'
        and error not like '%You''ve hit your fake limit'`),
  ).toEqual([]);
  expect(await tablesContaining(SECRET)).toEqual([]);
});
