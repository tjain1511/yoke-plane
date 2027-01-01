import { createHash } from 'node:crypto';
import { SecretBindingView, SecretSourceView } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { CLOCK_DELAY, IDLE, SECRET } from '../support/settings.ts';
import { query } from '../support/stack.ts';

const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 8);
// They contain the secret that is searched for in the logs and the database afterwards.
const [BEFORE, AFTER] = [`${SECRET}-before`, `${SECRET}-after`];
const fixed = (value: string) => ({ config: { kind: 'static' }, credential: { value } });

it('gives a machine that slept the new value of a secret (R22)', async () => {
  const admin = await Browser.signIn('admin');
  const source = await admin.post(`${ORG}/secret-sources`, SecretSourceView, {
    name: 'Walk-through',
    ...fixed(BEFORE),
  });
  const binding = await admin.post(`${ORG}/secret-bindings`, SecretBindingView, {
    sourceId: source.id,
    mode: 'optional',
    delivery: { type: 'environment', variables: { WALK_THROUGH: 'value' } },
  });

  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, '/env WALK_THROUGH');
  expect(await conversation.answer(await conversation.firstTurn())).toBe('unset');
  const { id } = await conversation.machine();

  // Chosen for a session that runs already, it counts from the next turn.
  const chosen = await member.refusal(`${conversation.path}/secret-bindings`, {
    method: 'PUT',
    body: { bindingIds: [binding.id] },
  });
  expect(chosen).toBe('ok');
  expect(await conversation.ask('/fingerprint WALK_THROUGH')).toBe(fingerprint(BEFORE));
  expect(await conversation.ask('/refresh WALK_THROUGH')).toBe(fingerprint(BEFORE));

  await conversation.machineToBe('paused', IDLE + CLOCK_DELAY);
  const changed = await admin.refusal(`${ORG}/secret-sources/${source.id}/configuration`, {
    method: 'PUT',
    body: fixed(AFTER),
  });
  expect(changed).toBe('ok');
  expect(await conversation.ask('/fingerprint WALK_THROUGH')).toBe(fingerprint(AFTER));
  expect((await conversation.machine()).id).toBe(id);

  const reads = await query<{ outcome: string }>(
    "select outcome from audit_log where action = 'secret_source.resolve' and target_id = $1 order by id",
    [source.id],
  );
  expect(reads.length).toBeGreaterThanOrEqual(3);
  expect(reads.every(({ outcome }) => outcome === 'ok')).toBe(true);
});
