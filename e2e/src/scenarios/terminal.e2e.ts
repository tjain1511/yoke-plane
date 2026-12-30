import { AccessGrant, AccessOpened, AccessServerFrame, AuditEntry, page } from '@yoke/contracts';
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
