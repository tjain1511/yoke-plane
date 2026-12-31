import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  AccessGrant,
  AccessOpened,
  AccessServerFrame,
  AccessState,
  AuditEntry,
  page,
  SshOpened,
} from '@yoke/contracts';
import { beforeAll, describe, expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { PROMPT, until } from '../support/settings.ts';

let admin: Browser;
let member: Browser;
beforeAll(async () => {
  [admin, member] = await Promise.all([Browser.signIn('admin'), Browser.signIn('member')]);
});

/** One end of a terminal, as the web app has it. */
function watch(opened: AccessOpened, connection: { at?: string; origin?: string }) {
  const seen = { text: '', frames: [] as AccessServerFrame[], status: 0, closed: false };
  const socket = member.openSocket(`${opened.streamPath}?ticket=${opened.ticket}`, connection);
  socket.on('message', (data: Buffer, isBinary) => {
    if (isBinary) seen.text += data.toString();
    else seen.frames.push(AccessServerFrame.parse(JSON.parse(data.toString())));
  });
  socket.on('unexpected-response', (_request, response) => {
    seen.status = response.statusCode ?? 0;
  });
  socket.on('error', () => undefined);
  socket.on('close', () => {
    seen.closed = true;
  });
  return {
    seen,
    type: (text: string) => {
      socket.send(Buffer.from(text), { binary: true });
    },
  };
}

describe.each([
  ['the development server', 'http://127.0.0.1:5173'],
  ['nginx as in the production image', 'http://web-nginx:8080'],
])('a terminal through %s', (_name, at) => {
  it('echoes until an admin ends it, and leaves nothing of it in the audit log', async () => {
    const conversation = await Conversation.start(member, 'hello');
    await conversation.answer(await conversation.firstTurn());
    const access = `${conversation.path}/access`;
    const open = () => member.post(access, AccessOpened, { kind: 'terminal' });

    // Another site has the cookies, but not the origin.
    const foreign = watch(await open(), { at, origin: 'http://evil.example' });
    expect(await until('the refusal', PROMPT, () => foreign.seen.status || undefined)).toBe(403);
    expect(await admin.refusal(access, post({ kind: 'terminal' }))).toBe('403 forbidden');

    const opened = await open();
    const { seen, type } = watch(opened, { at });
    await until('the shell', PROMPT, () => seen.frames.some(({ type }) => type === 'ready'));
    type('echo "said-$((40 + 2))"\r');
    await until('the echo', PROMPT, () => seen.text.includes('said-42'));

    expect((await admin.call(`${access}/${opened.grant.id}`, { method: 'DELETE' })).status).toBeLessThan(300);
    await until('the end', PROMPT, () => seen.closed);
    expect(seen.frames.at(-1)).toEqual({ type: 'ended', reason: 'ended_by_admin' });
    const grant = await member.get(`${access}/${opened.grant.id}`, AccessGrant);
    expect(grant.endReason).toBe('ended_by_admin');

    const { items } = await admin.get(`${ORG}/audit?limit=100`, page(AuditEntry));
    const ours = items.filter((entry) => JSON.stringify(entry).includes(opened.grant.id));
    expect(ours.map(({ action }) => action)).toEqual(
      expect.arrayContaining(['access.opened', 'access.connected', 'access.ended', 'access.revoked']),
    );
    expect(JSON.stringify(items)).not.toContain('said-');
  });
});

/** The client of OpenSSH, straight to the port of the api, as from the computer of a person. */
function openssh(username: string, command: string) {
  const options = ['StrictHostKeyChecking=no', 'UserKnownHostsFile=/dev/null', 'LogLevel=ERROR'];
  const program = spawn('ssh', [
    ...['-F', 'none', '-T', '-p', '2222', ...options.flatMap((option) => ['-o', option])],
    `${username}@api`,
    command,
  ]);
  const seen = { out: '', err: '' };
  program.stdout.on('data', (data: Buffer) => (seen.out += data.toString()));
  program.stderr.on('data', (data: Buffer) => (seen.err += data.toString()));
  return { seen, ended: once(program, 'close').then(([code]) => code as number | null) };
}

describe('SSH with a one-time name', () => {
  it('shows in the session while somebody is connected, and is over once an admin ends it', async () => {
    const conversation = await Conversation.start(member, 'hello');
    await conversation.answer(await conversation.firstTurn());
    const access = `${conversation.path}/access`;
    const opened = await member.post(`${conversation.path}/ssh`, SshOpened);
    const open = openssh(opened.username, 'while :; do echo tick; sleep 0.2; done');
    await until('the output', PROMPT, () => open.seen.out.includes('tick'));

    const connected = await until('the open connection', PROMPT, async () => {
      const state = await admin.get(access, AccessState);
      return state.grants.find(({ ssh }) => ssh?.connections === 1);
    });
    expect(connected).toMatchObject({ id: opened.grant.id, ssh: { by: 'name', key: null } });

    expect((await admin.call(`${access}/${opened.grant.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await open.ended).toBe(255);
    const again = openssh(opened.username, 'echo here');
    expect(await again.ended).toBe(255);
    expect(again.seen.out).toBe('');
    expect((await member.get(access, AccessState)).grants).toEqual([]);

    const { items } = await admin.get(`${ORG}/audit?limit=100`, page(AuditEntry));
    expect(JSON.stringify(items)).not.toContain(opened.username);
    expect(admin.received.join('')).not.toContain(opened.username);
  });
});
