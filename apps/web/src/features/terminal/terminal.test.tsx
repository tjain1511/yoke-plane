import {
  type AccessEndReason,
  AccessEndReason as EndReasons,
  type AccessOpened,
  type AccessRefusal,
  type AccessServerFrame,
  type AccessState,
  type Role,
  type Session,
} from '@yoke/contracts';
import { act, screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listed, machine, ME, sessions } from '../../demo/demo-data.ts';
import { accessRoute } from '../../demo/demo-terminal.ts';
import { FakeAccessSocket } from '../../testing/fake-access-socket.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { snapshotOf } from '../../testing/snapshot.ts';
import { END_TEXTS } from './end-texts.ts';
import { TerminalLink } from './terminal-link.ts';
// Loaded before the first test, see `renderApp`.
import '../chat/session-page.tsx';
import './terminal-screen.tsx';

/** jsdom draws nothing, so an emulator that only remembers takes the place of xterm. */
const { FakeTerminal } = vi.hoisted(() => {
  const nothing = { dispose: () => undefined };
  class FakeTerminal {
    static last: FakeTerminal | undefined;
    text = '';
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    element: HTMLElement | undefined;
    selection = '';
    pasted = '';
    /** Not on the screen yet. */
    holdsBack = false;
    #waiting: (() => void)[] = [];
    onType: (text: string) => void = () => undefined;
    onKey: (event: KeyboardEvent) => boolean = () => true;
    #input = document.createElement('textarea');
    constructor(options: Record<string, unknown>) {
      this.options = options;
      FakeTerminal.last = this;
    }
    open(place: HTMLElement) {
      this.element = document.createElement('div');
      this.element.innerHTML = '<div class="xterm-screen"></div>';
      this.#input.setAttribute('aria-label', 'Terminal input');
      this.#input.addEventListener('keydown', (event) => this.onKey(event));
      this.element.append(this.#input);
      place.append(this.element);
    }
    write(data: Uint8Array, done: () => void) {
      this.text += new TextDecoder().decode(data);
      if (this.holdsBack) this.#waiting.push(done);
      else done();
    }
    draw() {
      for (const done of this.#waiting.splice(0)) done();
    }
    onData(listener: (text: string) => void) {
      this.onType = listener;
    }
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.onKey = handler;
    }
    focus() {
      this.#input.focus();
    }
    reset() {
      this.text = '';
    }
    clear() {
      this.text = '';
    }
    modes = { applicationCursorKeysMode: false, mouseTrackingMode: 'none' };
    parser = { registerCsiHandler: () => nothing, registerEscHandler: () => nothing };
    /** The last line only. */
    buffer = {
      active: {
        type: 'normal',
        baseY: 0,
        cursorY: 0,
        viewportY: 0,
        getNullCell: () => ({ getWidth: () => 1, getChars: () => '' }),
        getLine: () => ({
          getCell: (column: number) => ({
            getWidth: () => 1,
            getChars: () => this.#line.charAt(column),
          }),
        }),
        cursorX: 0,
      },
    };
    get #line() {
      return this.text.split('\n').at(-1) ?? '';
    }
    moveCursor() {
      this.buffer.active.cursorX = this.#line.length;
    }
    input(text: string) {
      this.onType(text);
    }
    paste(text: string) {
      this.pasted += text;
    }
    onResize = vi.fn();
    onScroll = vi.fn();
    loadAddon = vi.fn();
    clearSelection = vi.fn();
    hasSelection() {
      return this.selection !== '';
    }
    getSelection() {
      return this.selection;
    }
    dispose = vi.fn();
  }
  return { FakeTerminal };
});
vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit = vi.fn();
  },
}));
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss = vi.fn();
    dispose = vi.fn();
  },
}));
const { find } = vi.hoisted(() => ({ find: vi.fn() }));
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class {
    #tell: (results: { resultIndex: number; resultCount: number }) => void = () => undefined;
    onDidChangeResults(listener: (results: { resultIndex: number; resultCount: number }) => void) {
      this.#tell = listener;
    }
    findNext(text: string) {
      find('next', text);
      this.#tell({ resultIndex: 2, resultCount: 3 });
    }
    findPrevious(text: string) {
      find('previous', text);
      this.#tell({ resultIndex: 1, resultCount: 3 });
    }
    clearDecorations = vi.fn();
  },
}));

const now = Date.now();
const [example] = sessions(now);
if (!example) throw new Error('no example session');
const session: Session = { ...example, title: 'Fix the test', machine: machine(now) };
const running = session;
const path = `/api/v1/orgs/acme/sessions/${session.id}`;
const OPEN = `POST ${path}/access`;
const GRANT = '00000000-0000-4000-8000-000000000077';

afterEach(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  FakeTerminal.last = undefined;
});

const stateWith = (refusal: AccessRefusal | null): AccessState => ({
  terminal: { available: refusal === null, refusal },
  port: { available: false, refusal: 'disabled' },
  page: { available: false, refusal: 'disabled' },
  ssh: { available: false, refusal: 'not_configured', names: true, hasKey: false, directory: null },
  desktop: { available: false, refusal: 'disabled', mayDrive: false, watchFirst: false },
  allowedPorts: [],
  publicPages: false,
  listening: [],
  sshServer: null,
  grants: [],
});
async function answerOpen(): Promise<AccessOpened> {
  const opened = (await accessRoute(session, 'POST', { body: { kind: 'terminal' } }).json()) as AccessOpened;
  return {
    ...opened,
    grant: { ...opened.grant, id: GRANT },
    ticket: 'one-time',
    streamPath: `${path}/access/${GRANT}/stream`,
  };
}

async function openSession({
  refusal = null,
  role = 'member',
  session = running,
}: { refusal?: AccessRefusal | null; role?: Role; session?: Session } = {}) {
  const server = new FakeServer({
    ...ME,
    organizations: ME.organizations.map((organization) => ({ ...organization, role })),
  })
    .on(`GET ${path}`, () => Response.json(session))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/access`, () => Response.json(stateWith(refusal)))
    .on(OPEN, async () => Response.json(await answerOpen(), { status: 201 }))
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(session)]));
  const app = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: session.title });
  app.streams.at(-1)?.open();
  app.streams.at(-1)?.send(snapshotOf([], { session }));
  const terminal = () => {
    if (!FakeTerminal.last) throw new Error('there is no terminal');
    return FakeTerminal.last;
  };
  const socket = (count = 1) =>
    waitFor(() => {
      const found = app.sockets[count - 1];
      if (!found) throw new Error('no socket');
      return found;
    });
  return { ...app, server, terminal, socket };
}

const readyWith = (resumeKey: string, received = 0): AccessServerFrame => ({
  type: 'ready',
  expiresAt: new Date(now + 3_600_000).toISOString(),
  flow: { resumeKey, received },
});

async function openTerminal() {
  const app = await openSession();
  await app.user.click(await screen.findByRole('button', { name: 'Terminal' }));
  const socket = await app.socket();
  await screen.findByRole('textbox', { name: 'Terminal input' });
  socket.tell({ type: 'ready', expiresAt: new Date(now + 3_600_000).toISOString() });
  return { ...app, first: socket };
}

describe('the button', () => {
  it('is only there for people who may have a terminal', async () => {
    const refused = await openSession({ refusal: 'disabled' });
    await waitFor(() => {
      expect(refused.server.callsTo(`GET ${path}/access`)).toHaveLength(1);
    });
    expect(screen.queryByRole('button', { name: 'Terminal' })).not.toBeInTheDocument();
    refused.unmount();
    await openSession({ role: 'viewer', refusal: 'permission' });
    expect(screen.queryByRole('button', { name: 'Terminal' })).not.toBeInTheDocument();
  });

  it('says why it does nothing when there can be no terminal', async () => {
    const { user, server } = await openSession({ refusal: 'not_supported' });
    const button = await screen.findByRole('button', { name: 'Terminal' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAccessibleDescription('This machine cannot offer a terminal.');
    await user.click(button);
    expect(server.callsTo(OPEN)).toHaveLength(0);
  });

  it('opens a terminal that waits for the machine', async () => {
    const paused: Session = { ...session, machine: { ...machine(now), status: 'paused' } };
    const app = await openSession({ refusal: 'machine_not_running', session: paused });
    app.server.on(`POST ${path}/machine/wake`, () => Response.json(paused, { status: 202 }));
    await app.user.click(await screen.findByRole('button', { name: 'Terminal' }));
    // The same click wakes it.
    expect(app.server.callsTo(`POST ${path}/machine/wake`)[0]?.body).toEqual({ startNew: false });
    expect(await screen.findByText(/^The machine is waking up\. The terminal opens/)).toBeInTheDocument();
    const status = (state: 'resuming' | 'running') =>
      app.streams
        .at(-1)
        ?.send(snapshotOf([], { session: { ...session, machine: { ...machine(now), status: state } } }));
    status('resuming');
    expect(await screen.findByText(/^The machine is waking up/)).toBeInTheDocument();
    expect(app.server.callsTo(OPEN)).toHaveLength(0);
    status('running');
    (await app.socket()).tell(readyWith('key-1'));
    expect(await screen.findByText('Connected')).toBeInTheDocument();
  });
});

describe('the terminal', () => {
  it('connects with its ticket, shows output and sends what is typed', async () => {
    const { first, terminal, container, server } = await openTerminal();
    expect(server.callsTo(OPEN)[0]?.body).toEqual({ kind: 'terminal' });
    expect(first.path).toBe(`${path}/access/${GRANT}/stream?ticket=one-time&flow=1`);
    expect(first.binaryType).toBe('arraybuffer');
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(first.frames).toEqual([{ type: 'resize', cols: 80, rows: 24 }]);
    first.print('$ ');
    expect(terminal().text).toBe('$ ');
    terminal().onType('ls ü\r');
    expect(first.typed).toBe('ls ü\r');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('keeps what is typed before the shell is there', async () => {
    const app = await openSession();
    await app.user.click(await screen.findByRole('button', { name: 'Terminal' }));
    const socket = await app.socket();
    await screen.findByRole('textbox', { name: 'Terminal input' });
    app.terminal().onType('make\r');
    expect(socket.typed).toBe('');
    socket.tell(readyWith('key-1'));
    expect(socket.typed).toBe('make\r');
  });

  it('goes on after the page was loaded again, and when it was hidden', async () => {
    const app = await openTerminal();
    app.first.tell(readyWith('key-1'));
    app.unmount();
    // Not a goodbye, which would end the shell.
    expect(app.first.closedWith).toBe(4000);

    const again = await openSession();
    const second = await again.socket();
    expect(second.path).toBe(`${path}/access/${GRANT}/stream?resume=key-1&replay=1`);
    await screen.findByRole('textbox', { name: 'Terminal input' });
    const ready = readyWith('key-2', 5);
    if (ready.type === 'ready' && ready.flow) ready.flow.from = 1_000;
    second.tell(ready);
    second.print('$ make');
    expect(again.terminal().text).toBe('$ make');
    again.terminal().onType('x');
    expect(second.typed).toBe('x');
    expect(again.server.callsTo(OPEN)).toHaveLength(0);

    const button = screen.getByRole('button', { name: 'Terminal' });
    await again.user.click(button);
    expect(second.closedWith).toBe(4000);
    await again.user.click(button);
    expect((await again.socket(2)).path).toContain('resume=key-2&replay=1');
  });

  it('says that it went on in another tab of the browser, and leaves it alone', async () => {
    const { first, server } = await openTerminal();
    first.tell(readyWith('key-1'));
    first.drop(4001);
    expect(await screen.findByRole('alert')).toHaveTextContent('goes on in another tab');
    expect(server.callsTo(`DELETE ${path}/access/${GRANT}`)).toHaveLength(0);
  });

  it('has several shells, which go on behind each other and end one by one', async () => {
    const { user, first, socket, container } = await openTerminal();
    first.tell(readyWith('key-1'));
    await user.click(screen.getByRole('button', { name: 'New terminal' }));
    const second = await socket(2);
    second.tell(readyWith('key-2'));
    const tab = (number: number) => screen.getByRole('tab', { name: `Terminal ${String(number)}` });
    expect(tab(2)).toHaveAttribute('aria-selected', 'true');
    expect(first.readyState).toBe(1);
    expect(await axeViolations(container)).toEqual([]);
    tab(2).focus();
    await user.keyboard('{ArrowLeft}');
    expect(tab(1)).toHaveAttribute('aria-selected', 'true');
    expect(tab(1)).toHaveFocus();
    const input = (number: number) =>
      within(document.getElementById(tab(number).getAttribute('aria-controls') ?? '') ?? document.body)
        // Behind the other one it is hidden.
        .getByRole('textbox', { name: 'Terminal input', hidden: true });
    input(1).focus();
    await user.click(tab(2));
    expect(input(2)).toHaveFocus();
    await user.click(tab(1));
    expect(input(1)).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Close terminal 1' }));
    // Without a code: the shell ends.
    expect(first.closedWith).toBeNull();
    expect(second.readyState).toBe(1);
    expect(screen.queryByRole('tab', { name: /^Terminal/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close the terminal' }));
    expect(second.closedWith).toBeNull();
    expect(sessionStorage).toHaveLength(0);
  });

  it('can be left with F6, resized with the arrow keys, and closed', async () => {
    const { user, first } = await openTerminal();
    screen.getByRole('textbox', { name: 'Terminal input' }).focus();
    await user.keyboard('{F6}');
    expect(screen.getByRole('button', { name: 'Close the terminal' })).toHaveFocus();
    const handle = screen.getByRole('separator', { name: 'Height of the terminal' });
    handle.focus();
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowDown}');
    expect(handle).toHaveAttribute('aria-valuenow', '50');
    await user.click(screen.getByRole('button', { name: 'Close the terminal' }));
    expect(first.readyState).toBe(3);
    expect(screen.queryByRole('region', { name: 'Terminal' })).not.toBeInTheDocument();
  });

  it('has the keys that a phone lacks, and typing goes on after one', async () => {
    const { user, first, terminal } = await openTerminal();
    const input = screen.getByRole('textbox', { name: 'Terminal input' });
    input.focus();
    for (const name of ['Esc', 'Tab', 'Ctrl+C', 'Up']) {
      await user.click(screen.getByRole('button', { name }));
    }
    expect(first.typed).toBe('\x1b\t\x03\x1b[A');
    expect(input).toHaveFocus();
    // Such as an editor that fills the screen.
    terminal().modes.applicationCursorKeysMode = true;
    await user.click(screen.getByRole('button', { name: 'Left' }));
    expect(first.typed.endsWith('\x1bOD')).toBe(true);
  });

  it('says in words why it ended, and opens another one', async () => {
    const { user, first, socket, server, terminal } = await openTerminal();
    first.print('old');
    first.tell({ type: 'ended', reason: 'machine_paused' });
    first.drop();
    expect(await screen.findByRole('alert')).toHaveTextContent('The machine was paused');
    expect(screen.getByText('Ended')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    const second = await socket(2);
    expect(terminal().text).toBe('');
    second.tell({ type: 'ready', expiresAt: new Date(now).toISOString() });
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(server.callsTo(OPEN)).toHaveLength(2);
  });

  it('asks for the reason when the connection broke without one', async () => {
    const { first, server, user, socket } = await openTerminal();
    const { grant } = await answerOpen();
    const endReason: AccessEndReason = 'ended_by_admin';
    server.on(`GET ${path}/access/${GRANT}`, () => Response.json({ ...grant, endReason }));
    first.drop();
    expect(await screen.findByRole('alert')).toHaveTextContent('An admin ended the terminal');
    server.on(`GET ${path}/access/${GRANT}`, () => apiError(500, 'internal'));
    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    (await socket(2)).drop();
    expect(await screen.findByText('The connection was lost')).toBeInTheDocument();
  });

  it('shows why it was refused', async () => {
    const { server, user } = await openSession();
    server.on(OPEN, () => apiError(409, 'conflict', 'this session already has 20 open terminals and ports'));
    await user.click(await screen.findByRole('button', { name: 'Terminal' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The terminal could not be opened');
  });

  it('says how much was drawn, so that the shell knows when to wait', async () => {
    const { first, terminal } = await openTerminal();
    first.tell(readyWith('key-1'));
    terminal().holdsBack = true;
    first.print('x'.repeat(100_000));
    expect(first.of('ack')).toEqual([]);
    terminal().draw();
    expect(first.of('ack')).toEqual([{ type: 'ack', bytes: 100_000 }]);
    first.print('y');
    terminal().draw();
    expect(first.of('ack')).toHaveLength(1);
  });

  it('comes back after a break, with nothing lost and nothing twice', async () => {
    const { first, terminal, socket, server } = await openTerminal();
    first.tell(readyWith('key-1'));
    first.print('$ make\r\n');
    terminal().onType('ab');
    first.tell({ type: 'pong', id: 1, received: 1, machineMs: 30 });
    first.drop();
    expect(await screen.findByText('Reconnecting…')).toBeInTheDocument();
    const second = await socket(2);
    expect(second.path).toBe(`${path}/access/${GRANT}/stream?resume=key-1&from=8`);
    // Typed ahead.
    terminal().onType('c');
    expect(second.typed).toBe('');
    // The api has "a", and "b" got lost.
    second.tell(readyWith('key-2', 1));
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(second.typed).toBe('bc');
    second.print('done');
    expect(terminal().text).toBe('$ make\r\ndone');
    // Nothing was asked anew.
    expect(server.callsTo(OPEN)).toHaveLength(1);
    second.drop();
    expect((await socket(3)).path).toContain('resume=key-2&from=12');
  });

  it('opens no connection for a page that leaves at once', async () => {
    const openSocket = vi.fn((path: string) => new FakeAccessSocket(path));
    const start = () => {
      const link = new TerminalLink({
        open: answerOpen,
        openSocket,
        endReason: () => Promise.resolve(null),
        abandon: () => undefined,
        onOutput: () => undefined,
        onState: () => undefined,
        onLatency: () => undefined,
        resume: { grantId: GRANT, path: `${path}/access/${GRANT}/stream`, resumeKey: 'key-1' },
      });
      link.start();
      return link;
    };
    start().detach();
    const stays = start();
    await Promise.resolve();
    expect(openSocket).toHaveBeenCalledTimes(1);
    stays.detach();
  });

  it('notices a connection that died without a word, and does not say goodbye on it', async () => {
    vi.useFakeTimers();
    try {
      const sockets: FakeAccessSocket[] = [];
      const states: string[] = [];
      const link = new TerminalLink({
        open: answerOpen,
        openSocket: (path) => {
          const socket = new FakeAccessSocket(path);
          sockets.push(socket);
          return socket;
        },
        endReason: () => Promise.resolve(null),
        abandon: () => undefined,
        onOutput: (_, drawn) => {
          drawn();
        },
        onState: ({ status }) => states.push(status),
        onLatency: () => undefined,
      });
      link.start();
      await vi.advanceTimersByTimeAsync(0);
      sockets[0]?.tell(readyWith('key-1'));
      await vi.advanceTimersByTimeAsync(13_000);
      expect(states).toEqual(['connected', 'reconnecting']);
      // A close without a code would end the shell, if it ever arrived.
      expect(sockets[0]?.closedWith).toBe(4000);
      expect(sockets[1]?.path).toContain('resume=key-1');
      // For longer than the api waits.
      await vi.advanceTimersByTimeAsync(80_000);
      expect(states.at(-1)).toBe('ended');
      const tried = sockets.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(tried);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up when the grant is over meanwhile', async () => {
    const { first, socket, server } = await openTerminal();
    const { grant } = await answerOpen();
    first.tell(readyWith('key-1'));
    first.drop();
    server.on(`GET ${path}/access/${GRANT}`, () => Response.json({ ...grant, endReason: 'session_ended' }));
    (await socket(2)).drop();
    expect(await screen.findByRole('alert')).toHaveTextContent('The session has ended');
  });

  it('ends the shell when somebody leaves during a break', async () => {
    const { first, server, user, socket } = await openTerminal();
    server.on(`DELETE ${path}/access/${GRANT}`, async () => Response.json((await answerOpen()).grant));
    first.tell(readyWith('key-1'));
    first.drop();
    await socket(2);
    await user.click(screen.getByRole('button', { name: 'Close the terminal' }));
    await waitFor(() => {
      expect(server.callsTo(`DELETE ${path}/access/${GRANT}`)).toHaveLength(1);
    });
  });

  it('tells how far away the machine is, and then shows keys before their echo', async () => {
    const { first, terminal, container } = await openTerminal();
    const print = (text: string) => {
      first.print(text);
      terminal().moveCursor();
    };
    // The time that the page itself takes, on a busy machine, is no part of the distance.
    vi.useFakeTimers({ toFake: ['performance'] });
    first.tell(readyWith('key-1'));
    expect(first.of('ping')).toEqual([{ type: 'ping', id: 1 }]);
    first.tell({ type: 'pong', id: 1, received: 0, machineMs: 250 });
    expect(await screen.findByRole('button', { name: 'Distance: 250 ms' })).toBeInTheDocument();
    const predicted = () => container.querySelector('[data-predictions]')?.textContent;
    print('sh$ ');
    first.print('');
    terminal().onType('l');
    expect(predicted()).toBe('');
    // An answer that is earlier than the distance allows would not count.
    vi.advanceTimersByTime(180);
    terminal().moveCursor();
    terminal().text += 'l';
    terminal().moveCursor();
    first.print('');
    terminal().onType('s');
    // The key, and the cursor after it.
    expect(predicted()).toBe('s ');
    expect(terminal().text).toBe('sh$ l');
  });

  it('searches, and gives the focus back', async () => {
    const { user } = await openTerminal();
    await user.click(screen.getByRole('button', { name: 'Terminal options' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Search/ }));
    const field = await screen.findByRole('textbox', { name: 'Search in the output' });
    await waitFor(() => {
      expect(field).toHaveFocus();
    });
    await user.keyboard('err{Enter}');
    expect(find.mock.calls.at(-1)).toEqual(['previous', 'err']);
    expect(screen.getByText('2 of 3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next match' }));
    expect(screen.getByText('3 of 3')).toBeInTheDocument();
    await user.click(field);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Terminal input' })).toHaveFocus();
  });

  it('keeps what a person chose in this browser', async () => {
    const { user, terminal, unmount } = await openTerminal();
    const choose = async (role: string, name: RegExp) => {
      if (!screen.queryByRole('menu')) {
        await user.click(screen.getByRole('button', { name: 'Terminal options' }));
      }
      await user.click(await screen.findByRole(role, { name }));
    };
    await choose('menuitem', /^Larger text/);
    await choose('menuitem', /^Larger text/);
    expect(terminal().options['fontSize']).toBe(16);
    await user.keyboard('{Escape}');
    await choose('menuitemcheckbox', /^Screen reader/);
    expect(terminal().options['screenReaderMode']).toBe(true);
    await choose('menuitemradio', /^Never/);
    unmount();
    // Another tab, which has no terminals to go on with.
    sessionStorage.clear();
    await openTerminal();
    expect(terminal().options).toMatchObject({ fontSize: 16, screenReaderMode: true });
    await user.click(screen.getByRole('button', { name: 'Terminal options' }));
    expect(await screen.findByRole('menuitemradio', { name: /^Never/ })).toBeChecked();
  });

  it('has a Ctrl key for the next letter on a phone', async () => {
    const { user, first, terminal } = await openTerminal();
    const control = screen.getByRole('button', { name: 'Ctrl' });
    await user.click(control);
    expect(control).toHaveAttribute('aria-pressed', 'true');
    act(() => {
      terminal().onType('r');
    });
    expect(control).toHaveAttribute('aria-pressed', 'false');
    terminal().onType('r');
    expect(first.typed).toBe('\x12r');
  });

  it('has words for every reason', () => {
    expect(Object.keys(END_TEXTS).sort()).toEqual([...EndReasons.options].sort());
  });
});
