import { createHash } from 'node:crypto';
import { AccessOpened, SecretBindingView, SecretSourceView, SshOpened } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { CLOCK_DELAY, IDLE, PROMPT, SECRET, until } from '../support/settings.ts';
import { onMachine } from '../support/ssh.ts';
import { query } from '../support/stack.ts';
import { watchTerminal } from '../support/terminal.ts';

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

  // Chosen for a session that runs already.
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

it('has a value on the whole machine, without a turn, until it is taken away', async () => {
  const admin = await Browser.signIn('admin');
  const source = await admin.post(`${ORG}/secret-sources`, SecretSourceView, {
    name: 'Whole machine',
    ...fixed(BEFORE),
  });
  const binding = await admin.post(`${ORG}/secret-bindings`, SecretBindingView, {
    sourceId: source.id,
    mode: 'optional',
    delivery: { type: 'environment', variables: { WHOLE_MACHINE: 'value' } },
  });
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, 'hello');
  await conversation.answer(await conversation.firstTurn());
  const choose = async (bindingIds: string[]) => {
    const path = `${conversation.path}/secret-bindings`;
    expect(await member.refusal(path, { method: 'PUT', body: { bindingIds } })).toBe('ok');
  };
  // Only a part of a hash goes over the line, as the value must not be seen.
  const hash = 'printf %s "$WHOLE_MACHINE" | sha256sum | cut -c1-8';
  const { username } = await member.post(`${conversation.path}/ssh`, SshOpened);
  const sshToHave = (value: string) =>
    until('the value over SSH', PROMPT, async () => (await onMachine(username, hash)) === fingerprint(value));

  await choose([binding.id]);
  await sshToHave(BEFORE);
  const opened = await member.post(`${conversation.path}/access`, AccessOpened, { kind: 'terminal' });
  const { seen, type } = watchTerminal(member, opened);
  await until('the shell', PROMPT, () => seen.frames.some((frame) => frame.type === 'ready'));
  type(`${hash}\r`);
  await until('the value in the terminal', PROMPT, () => seen.text.includes(fingerprint(BEFORE)));

  const configuration = `${ORG}/secret-sources/${source.id}/configuration`;
  expect(await admin.refusal(configuration, { method: 'PUT', body: fixed(AFTER) })).toBe('ok');
  await sshToHave(AFTER);
  await choose([]);
  await sshToHave('');
  // None of this was a turn.
  expect(conversation.stream.all('turn.started')).toHaveLength(1);

  const entries = await query<{ action: string; detail: { variables: string[]; removed: string[] } }>(
    "select action, detail from audit_log where action like 'machine_environment.%' and detail::text like '%WHOLE_MACHINE%' order by id",
  );
  expect(entries.at(0)).toMatchObject({
    action: 'machine_environment.deliver',
    detail: { variables: expect.arrayContaining(['WHOLE_MACHINE']) as string[] },
  });
  // Others of this session stay, so the entry is of what it has now.
  expect(entries.at(-1)?.detail.removed).toEqual(['WHOLE_MACHINE']);
});
