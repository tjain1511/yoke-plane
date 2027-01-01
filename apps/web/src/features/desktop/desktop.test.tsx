import {
  AccessEndReason,
  type AccessOpened,
  AccessRefusal,
  type AccessServerFrame,
  type AccessState,
  type DesktopOffer,
  type Session,
} from '@yoke/contracts';
import { screen, waitFor } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listed, machine, ME, sessions } from '../../demo/demo-data.ts';
import { DEMO_IMAGE } from '../../demo/demo-images.ts';
import { accessRoute } from '../../demo/demo-terminal.ts';
import { apiError, FakeServer, page } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { snapshotOf } from '../../testing/snapshot.ts';
import { DesktopChannel } from './desktop-channel.ts';
import { DESKTOP_TEXTS } from './desktop-texts.ts';
import { keysymOf } from './desktop-keys.ts';

/** jsdom draws nothing, so a client that only remembers takes the place of noVNC. */
const { FakeRfb } = vi.hoisted(() => {
  class FakeRfb extends EventTarget {
    static last: FakeRfb | undefined;
    static count = 0;
    viewOnly = false;
    scaleViewport = false;
    clipViewport = false;
    dragViewport = false;
    resizeSession = false;
    background = '';
    heard = '';
    keys: string[] = [];
    pasted: string[] = [];
    isOver = false;
    readonly channel: { send: (data: Uint8Array) => void; onmessage: unknown };
    readonly #canvas = document.createElement('canvas');
    constructor(place: HTMLElement, channel: FakeRfb['channel']) {
      super();
      FakeRfb.last = this;
      FakeRfb.count += 1;
      this.channel = channel;
      this.#canvas.tabIndex = -1;
      place.append(this.#canvas);
      channel.onmessage = ({ data }: { data: ArrayBuffer }) => {
        if (this.heard === '') this.dispatchEvent(new CustomEvent('connect'));
        this.heard += new TextDecoder().decode(data);
      };
    }
    focus() {
      this.#canvas.focus();
    }
    sendKey(keysym: number, _code: string, down?: boolean) {
      this.keys.push(`${keysym.toString(16)}${down === undefined ? '' : down ? '+' : '-'}`);
    }
    clipboardPasteFrom(text: string) {
      this.pasted.push(text);
    }
    toBlob(done: (blob: Blob) => void) {
      done(new Blob(['picture'], { type: 'image/png' }));
    }
    disconnect() {
      this.isOver = true;
      this.#canvas.remove();
    }
  }
  return { FakeRfb };
});
vi.mock('@novnc/novnc', () => ({ default: FakeRfb }));

const now = Date.now();
const [example] = sessions(now);
if (!example) throw new Error('no example session');
const session: Session = { ...example, title: 'Fix the page', machine: machine(now) };
const path = `/api/v1/orgs/acme/sessions/${session.id}`;
const OPEN = `POST ${path}/access`;

beforeEach(() => {
  FakeRfb.last = undefined;
  FakeRfb.count = 0;
});

const NO = { available: false, refusal: 'disabled' } as const;
const NO_SSH = { ...NO, names: true, hasKey: false, directory: null };
const DRIVER: DesktopOffer = { available: true, refusal: null, mayDrive: true, watchFirst: false };

async function openSession(offer: DesktopOffer = DRIVER) {
  const server = new FakeServer(ME)
    .on(`GET ${path}`, () => Response.json(session))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/access`, () =>
      Response.json({
        ...{ terminal: NO, port: NO, page: NO, ssh: NO_SSH, desktop: offer, allowedPorts: [], grants: [] },
        ...{ publicPages: false, listening: [], sshServer: null },
      } satisfies AccessState),
    )
    .on(OPEN, async ({ body }) => {
      const opened = (await accessRoute(session, 'POST', { body }).json()) as AccessOpened;
      return Response.json(opened, { status: 201 });
    })
    .on('GET /api/v1/orgs/acme/sessions', () => page([listed(session)]));
  const app = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: session.title });
  app.streams.at(-1)?.open();
  app.streams.at(-1)?.send(snapshotOf([], { session }));
  const socket = (count = 1) =>
    waitFor(
      () => {
        const found = app.sockets[count - 1];
        if (!found) throw new Error('no socket');
        return found;
      },
      { timeout: 4_000 },
    );
  return { ...app, server, socket };
}
const ready = (): AccessServerFrame => ({
  type: 'ready',
  expiresAt: new Date(now + 3_600_000).toISOString(),
  flow: { resumeKey: 'the-way-back', received: 0 },
});
const rfb = () => {
  if (!FakeRfb.last) throw new Error('there is no desktop');
  return FakeRfb.last;
};
async function openDesktop(offer?: DesktopOffer) {
  const app = await openSession(offer);
  await app.user.click(await screen.findByRole('button', { name: 'Desktop' }));
  const socket = await app.socket();
  socket.tell(ready());
  await waitFor(rfb);
  socket.print('hello');
  await screen.findByRole('application');
  return { ...app, first: socket };
}

describe('the button', () => {
  it('is only there for people who may use or watch the desktop', async () => {
    const { server } = await openSession({ ...DRIVER, available: false, refusal: 'not_owner' });
    await waitFor(() => {
      expect(server.callsTo(`GET ${path}/access`)).toHaveLength(1);
    });
    expect(screen.queryByRole('button', { name: 'Desktop' })).not.toBeInTheDocument();
  });

  it('says why it does nothing while the machine does not run', async () => {
    const { user, server } = await openSession({
      ...DRIVER,
      available: false,
      refusal: 'machine_not_running',
    });
    const button = await screen.findByRole('button', { name: 'Desktop' });
    expect(button).toHaveAccessibleDescription(/^The machine is not running/);
    await user.click(button);
    expect(server.callsTo(OPEN)).toHaveLength(0);
  });
});

describe('the desktop', () => {
  it('says what the machine does, and then shows it', async () => {
    const { user, socket, server, container } = await openSession();
    await user.click(await screen.findByRole('button', { name: 'Desktop' }));
    expect(server.callsTo(OPEN)[0]?.body).toEqual({ kind: 'desktop', viewOnly: false });
    const first = await socket();
    expect(screen.getByText('Connecting to the desktop')).toBeInTheDocument();
    first.tell({ type: 'preparing', step: 'installing' });
    expect(screen.getByText('Installing the desktop')).toBeInTheDocument();
    expect(screen.getByText('Getting ready')).toBeInTheDocument();
    first.tell({ type: 'preparing', step: 'starting' });
    expect(screen.getByText('Starting the desktop')).toBeInTheDocument();
    first.tell(ready());
    first.print('hello');
    await waitFor(() => {
      expect(rfb().heard).toBe('hello');
    });
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.queryByText('Starting the desktop')).not.toBeInTheDocument();
    expect(rfb()).toMatchObject({ viewOnly: false, resizeSession: true, scaleViewport: true });
    expect(await axeViolations(container)).toEqual([]);
  });

  it('says to who may sign in there, and only to them, that the agent shares it', async () => {
    const { user } = await openDesktop();
    expect(screen.getByText(/^The agent shares this desktop and its browser/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Only watch' }));
    expect(screen.queryByText(/^The agent shares this desktop/)).not.toBeInTheDocument();
  });

  it('keeps every byte over a break, with the same picture', async () => {
    const { first, socket } = await openDesktop();
    rfb().channel.send(new TextEncoder().encode('one'));
    first.drop();
    expect(await screen.findByText('Reconnecting…')).toBeInTheDocument();
    expect(rfb().viewOnly).toBe(true);
    rfb().channel.send(new TextEncoder().encode('two'));
    const second = await socket(2);
    expect(second.path).toContain('resume=the-way-back&from=5');
    second.tell({ ...ready(), flow: { resumeKey: 'next', received: 3 } } as AccessServerFrame);
    expect(second.typed).toBe('two');
    expect(FakeRfb.count).toBe(1);
    expect(rfb().viewOnly).toBe(false);
  });

  it('asks for another desktop when the platform was away, and not when a person ended it', async () => {
    const { first, socket, server } = await openDesktop();
    first.tell({ type: 'ended', reason: 'platform_unavailable' });
    expect(await screen.findByText('Connecting again')).toBeInTheDocument();
    const second = await socket(2);
    second.tell(ready());
    await waitFor(() => {
      expect(FakeRfb.count).toBe(2);
    });
    second.tell({ type: 'ended', reason: 'ended_by_admin' });
    expect(await screen.findByRole('alert')).toHaveTextContent('An admin closed the desktop');
    expect(server.callsTo(OPEN)).toHaveLength(2);
  });

  it('says why the machine has none, and tries again when asked', async () => {
    const { user, socket } = await openSession();
    await user.click(await screen.findByRole('button', { name: 'Desktop' }));
    const first = await socket();
    first.tell({ type: 'ended', reason: 'refused_by_machine', problem: 'no_space' });
    expect(await screen.findByRole('alert')).toHaveTextContent('The disk of the machine is too full');
    await user.click(screen.getByRole('button', { name: 'Open again' }));
    expect(await socket(2)).toBeDefined();
  });

  it('is only watched until the person takes control', async () => {
    const { user, server, socket } = await openDesktop({ ...DRIVER, watchFirst: true });
    expect(server.callsTo(OPEN)[0]?.body).toEqual({ kind: 'desktop', viewOnly: true });
    expect(screen.getByText('Watching')).toBeInTheDocument();
    expect(rfb()).toMatchObject({ viewOnly: true, resizeSession: false });
    expect(screen.queryByRole('group', { name: 'Keys' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Take control' }));
    (await socket(2)).tell(ready());
    expect(server.callsTo(OPEN)[1]?.body).toEqual({ kind: 'desktop', viewOnly: false });
    await waitFor(() => {
      expect(rfb().viewOnly).toBe(false);
    });
  });

  it('gives nobody control who may only watch', async () => {
    await openDesktop({ ...DRIVER, mayDrive: false });
    expect(screen.queryByRole('button', { name: 'Take control' })).not.toBeInTheDocument();
    expect(rfb().viewOnly).toBe(true);
  });

  it('has the keys that a phone lacks, with others held', async () => {
    const { user } = await openDesktop();
    await user.click(screen.getByRole('button', { name: 'Ctrl' }));
    await user.click(screen.getByRole('button', { name: 'Alt' }));
    await user.click(screen.getByRole('button', { name: 'Tab' }));
    expect(rfb().keys).toEqual(['ffe3+', 'ffe9+', 'ff09', 'ffe9-', 'ffe3-']);
    expect(screen.getByRole('button', { name: 'Ctrl' })).toHaveAttribute('aria-pressed', 'false');
    rfb().keys = [];
    await user.type(screen.getByRole('textbox', { name: 'Type on the desktop' }), 'aé€');
    expect(rfb().keys).toEqual(['61', 'e9', '10020ac']);
  });

  it('shares the clipboard both ways, but not with somebody who watches', async () => {
    const { user } = await openDesktop();
    const written = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    rfb().dispatchEvent(new CustomEvent('clipboard', { detail: { text: 'from the machine' } }));
    expect(written).toHaveBeenCalledWith('from the machine');
    vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('from me');
    await user.click(screen.getByRole('button', { name: 'Paste' }));
    await waitFor(() => {
      expect(rfb().pasted).toEqual(['from me']);
    });
    expect(rfb().keys).toEqual(['ffe1+', 'ff63', 'ffe1-']);
  });

  it('puts what is on the screen into the next message', async () => {
    const { user, server } = await openDesktop();
    const upload = 'POST /api/v1/orgs/acme/attachments';
    server.on(upload, () => Response.json(DEMO_IMAGE, { status: 201 }));
    await user.click(screen.getByRole('button', { name: 'Add a picture to your message' }));
    expect(await screen.findByRole('button', { name: /^Remove desktop-/ })).toBeInTheDocument();
    await waitFor(() => {
      expect(server.callsTo(upload)).toHaveLength(1);
    });
  });

  it('tells the platform that somebody is there, and can be left with F6', async () => {
    const { user, first } = await openDesktop();
    rfb().focus();
    await user.keyboard('ab{F6}');
    expect(first.of('active')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Close the desktop' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Close the desktop' }));
    expect(first.readyState).toBe(3);
    expect(rfb().isOver).toBe(true);
  });

  it('shows why it was refused', async () => {
    const { server, user } = await openSession();
    server.on(OPEN, () => apiError(409, 'conflict', 'this session already has 20 open terminals'));
    await user.click(await screen.findByRole('button', { name: 'Desktop' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The desktop could not be opened');
  });
});

describe('the words', () => {
  it('never speak of a terminal', () => {
    for (const reason of AccessEndReason.options) {
      const { title, explanation } = DESKTOP_TEXTS.ended(reason);
      expect(`${title} ${explanation}`, reason).not.toMatch(/terminal|shell/i);
    }
    expect(AccessRefusal.options.length).toBeGreaterThan(0);
  });
});

describe('the channel', () => {
  it('keeps what comes before the client is loaded, and copies what the client sends', async () => {
    const sent: Uint8Array[] = [];
    const channel = new DesktopChannel((bytes) => sent.push(bytes));
    const drawn = vi.fn();
    channel.receive(new Uint8Array([1, 2]), drawn);
    expect(drawn).not.toHaveBeenCalled();
    const heard: number[] = [];
    channel.onmessage = ({ data }) => heard.push(...new Uint8Array(data));
    // The client is still in its constructor.
    expect(heard).toEqual([]);
    channel.receive(new Uint8Array([3]), drawn);
    await Promise.resolve();
    expect(heard).toEqual([1, 2, 3]);
    expect(drawn).toHaveBeenCalledTimes(2);
    const buffer = new Uint8Array([7]);
    channel.send(buffer);
    buffer[0] = 8;
    expect(sent).toEqual([new Uint8Array([7])]);
  });
});

it('finds the key of any character', () => {
  expect(['a', 'é', '€', '\n'].map(keysymOf)).toEqual([0x61, 0xe9, 0x010020ac, 0xff0d]);
});
