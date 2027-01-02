import { once } from 'node:events';
import { type IncomingHttpHeaders, type IncomingMessage, request } from 'node:http';
import { AccessGrant, AccessOpened, AccessState } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { Browser, post } from '../support/browser.ts';
import { Conversation } from '../support/conversation.ts';
import { API } from '../support/programs.ts';
import { PROMPT, until, waitUntil } from '../support/settings.ts';

/** How long a page waits for its server: `SERVER_GRACE_SECONDS` of the domain. */
const SERVER_GRACE_SECONDS = 30;

/**
 * The machines of the local provider share their ports, so each server here has another one. They are below
 * those that the system gives to connections, and no other scenario has a server of its own.
 */
let lastPort = 18_500;
const nextPort = () => ++lastPort;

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
  const port = nextPort();

  const page = await member.post(`${conversation.path}/pages`, AccessGrant, { port, label: 'Preview' });
  expect(page).toMatchObject({ kind: 'page', port, label: 'Preview', openedHere: true, public: false });
  const { origin, hostname } = new URL(page.address ?? '');
  expect(hostname).toMatch(new RegExp(`^${String(port)}-[a-z2-7]{16}\\.ports\\.localhost$`));
  /** Follows the address as a browser does: through the product, which knows who this is. */
  const enter = async (browser: Browser) => {
    const response = await browser.fetch(`/pages/${hostname.split('.')[0] ?? ''}`);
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

/** A session with a shell on its machine, in which a server starts and stops as by the hand of a person. */
async function serverInTerminal() {
  const member = await Browser.signIn('member');
  const conversation = await Conversation.start(member, 'hello');
  await conversation.answer(await conversation.firstTurn());
  const access = `${conversation.path}/access`;
  const port = nextPort();

  const opened = await member.post(access, AccessOpened, { kind: 'terminal' });
  const terminal = member.openSocket(`${opened.streamPath}?ticket=${opened.ticket}`);
  let output = '';
  let ready = false;
  terminal.on('message', (data: Buffer, isBinary) => {
    if (isBinary) output += data.toString();
    else ready ||= data.toString().includes('"ready"');
  });
  await until('the shell', PROMPT, () => ready);
  const type = (text: string) => {
    terminal.send(Buffer.from(text), { binary: true });
  };
  // The patience with a server is longer than the idle time of this stack, after which the machine pauses.
  const atWork = setInterval(() => {
    type(' ');
  }, 3_000);
  const server = `require("http").createServer((q,s)=>s.end("here")).listen(${String(port)},"127.0.0.1",()=>console.log("up-"+6*7))`;
  const start = async () => {
    output = '';
    type(`node -e '${server}'\r`);
    await until('the server', PROMPT, () => output.includes('up-42'));
  };
  const state = () => member.get(access, AccessState);
  const listens = async () => (await state()).listening.some((found) => found.port === port);
  const pages = async () => (await state()).grants.filter(({ kind }) => kind === 'page');

  await start();
  await until('the port to appear', PROMPT, listens);
  const page = await member.post(`${conversation.path}/pages`, AccessGrant, { port, followsServer: true });
  expect(page).toMatchObject({ followsServer: true, listens: true });
  return {
    ...{ page, start, listens, pages },
    stop: async () => {
      type('\x03');
      await until('the page to say that its server is gone', PROMPT, async () =>
        (await pages()).some((one) => one.listens === false),
      );
    },
    read: () => member.get(`${access}/${page.id}`, AccessGrant),
    close: () => {
      clearInterval(atWork);
      terminal.close();
    },
  };
}

it('a page goes with its server', async () => {
  const { page, stop, listens, pages, read, close } = await serverInTerminal();
  await stop();
  await until('the page to go', SERVER_GRACE_SECONDS + PROMPT, async () => (await pages()).length === 0);
  expect(await listens()).toBe(false);
  expect(await read()).toMatchObject({ id: page.id, endReason: 'server_stopped' });
  close();
});

it('a page stays when its server is back at once', async () => {
  const { page, start, stop, pages, close } = await serverInTerminal();
  await stop();
  await start();
  await until('the page to have it back', PROMPT, async () => (await pages()).some((one) => one.listens));
  await waitUntil(new Date(Date.now() + (SERVER_GRACE_SECONDS + 2) * 1_000));
  expect(await pages()).toMatchObject([{ id: page.id, address: page.address, listens: true }]);
  close();
});
