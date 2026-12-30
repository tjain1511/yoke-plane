import { once } from 'node:events';
import { type IncomingHttpHeaders, type IncomingMessage, request } from 'node:http';
import { AccessGrant, AccessOpened, AccessState } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { API } from '../support/programs.ts';
import { PROMPT, until } from '../support/settings.ts';

/** A browser finds every name below `localhost` on its own machine. Here the api is another one. */
async function visit(
  address: string,
  cookie = '',
): Promise<{ status: number; headers: IncomingHttpHeaders; text: string }> {
  const { host, pathname, search } = new URL(address);
  const asked = request(`${API}${pathname}${search}`, { headers: { host, cookie }, agent: false }).end();
  const [response] = (await once(asked, 'response')) as [IncomingMessage];
  let text = '';
  for await (const chunk of response) text += String(chunk);
  return { status: response.statusCode ?? 0, headers: response.headers, text };
}

it('a server on the machine is seen through a page, until the port is closed', async () => {
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, 'hello');
  await conversation.answer(await conversation.firstTurn());
  const access = `${conversation.path}/access`;
  // The machines of the local provider share their ports.
  const port = 20_000 + Math.floor(Math.random() * 10_000);

  const page = await member.post(`${conversation.path}/pages`, AccessGrant, { port, label: 'Preview' });
  expect(page).toMatchObject({ kind: 'page', port, label: 'Preview', openedHere: true, public: false });
  const { origin, hostname } = new URL(page.address ?? '');
  expect(hostname).toMatch(new RegExp(`^${String(port)}-[a-z2-7]{16}\\.ports\\.localhost$`));
  /** Follows the address as a browser does: through the product, which knows who this is. */
  const enter = async (browser: Browser) => {
    const response = await browser.fetch(`/api/v1/pages/${hostname.split('.')[0] ?? ''}`);
    await response.text();
    return { status: response.status, address: response.headers.get('location') ?? '' };
  };
  const ticket = await enter(member);
  expect(ticket.status).toBe(303);
  const entered = await visit(ticket.address);
  const cookie = entered.headers['set-cookie']?.[0]?.split(';')[0] ?? '';
  expect(entered.status).toBe(303);

  const early = await visit(`${origin}/`, cookie);
  expect(early.status).toBe(502);
  expect(early.text).toContain(`Nothing answers on port ${String(port)}`);

  // What an agent would do in the background, done by hand in the terminal.
  const opened = await member.post(access, AccessOpened, { kind: 'terminal' });
  const terminal = member.openSocket(`${opened.streamPath}?ticket=${opened.ticket}`);
  let output = '';
  let ready = false;
  terminal.on('message', (data: Buffer, isBinary) => {
    if (isBinary) output += data.toString();
    else ready ||= data.toString().includes('"ready"');
  });
  await until('the shell', PROMPT, () => ready);
  const server = `require("http").createServer((q,s)=>s.end("made on the machine: "+q.url)).listen(${String(port)},"127.0.0.1",()=>console.log("up-"+6*7))`;
  terminal.send(Buffer.from(`node -e '${server}'\r`), { binary: true });
  await until('the server', PROMPT, () => output.includes('up-42'));

  expect(await visit(`${origin}/a?b=c`, cookie)).toMatchObject({
    status: 200,
    text: 'made on the machine: /a?b=c',
  });
  // Neither the ticket again, nor the address alone, nor somebody else.
  expect((await visit(ticket.address)).status).toBe(403);
  expect((await visit(`${origin}/`)).status).toBe(401);
  expect((await enter(await Browser.signIn('member2'))).status).toBe(404);
  // The machine says by itself what listens on it.
  await until('the machine to report the port', PROMPT, async () =>
    (await member.get(access, AccessState)).listening.some((found) => found.port === port),
  );

  const { grants } = await member.get(access, AccessState);
  expect(grants.filter(({ kind }) => kind !== 'terminal').map(({ id }) => id)).toEqual([page.id]);
  expect(await member.refusal(`${conversation.path}/pages`, post({ port }))).toBe('409 conflict');
  await member.call(`${access}/${page.id}`, { method: 'DELETE' });
  expect((await visit(`${origin}/`, cookie)).status).toBe(401);
  expect((await enter(member)).status).toBe(404);
  terminal.close();
});
