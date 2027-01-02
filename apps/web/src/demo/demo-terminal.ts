import {
  AddSshKey,
  AccessClientFrame,
  type AccessEndReason,
  type AccessGrant,
  type AccessOpened,
  type AccessRefusal,
  type AccessServerFrame,
  type AccessState,
  ChangePage,
  OpenAccess,
  OpenPage,
  type Session,
  type SshEnded,
  type SshKey,
  type SshOpened,
  type SshServer,
} from '@yoke/contracts';
import type { AccessSocket } from '../services.tsx';
import { DEMO_DESKTOPS } from './demo-desktop.ts';
import { ME } from './demo-data.ts';

const DEMO_PAGES = new Map<string, AccessGrant[]>();
const DEMO_SSH: SshServer = {
  host: 'yoke.example.test',
  port: 2222,
  hostKey: { type: 'ssh-ed25519', fingerprint: 'SHA256:pZ0madeUpForTheDemoAndOfNoUseAnywhere0000000' },
};
/** `?ssh=` in the address: `open` (people are connected), `keys` (no names) or `no-key` (nor a key).
 * Read once, because the panel changes the address. */
const SHOWN_SSH = new URLSearchParams(location.search).get('ssh');
let demoKeys: SshKey[] = [
  {
    id: '00000000-0000-4000-8000-0000000000b1',
    name: 'laptop',
    type: 'ssh-ed25519',
    fingerprint: 'SHA256:Q1madeUpForTheDemoAndOfNoUseAnywhere00000000',
    createdAt: new Date(Date.now() - 12 * 86_400_000).toISOString(),
    lastUsedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  },
];

/** The SSH keys of the person. */
export function sshKeyRoute(method: string, id: string | undefined, body: unknown): Response {
  if (method === 'GET') return Response.json({ items: demoKeys });
  if (method === 'DELETE') {
    demoKeys = demoKeys.filter((key) => key.id !== id);
    return new Response(null, { status: 204 });
  }
  const { publicKey, name } = AddSshKey.parse(body);
  const [type = '', , comment] = publicKey.split(' ');
  const key: SshKey = {
    id: crypto.randomUUID(),
    name: name ?? comment ?? type,
    type,
    fingerprint: `SHA256:${btoa(publicKey).replace(/\W/g, '').slice(0, 43)}`,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
  };
  demoKeys = [...demoKeys, key];
  return Response.json(key, { status: 201 });
}

const at = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
const newGrant = (session: Session): AccessGrant => ({
  id: crypto.randomUUID(),
  sessionId: session.id,
  generation: session.machine?.generation ?? 1,
  kind: 'terminal',
  port: null,
  viewOnly: false,
  clipboard: false,
  label: null,
  userId: ME.user.id,
  user: ME.user,
  createdAt: at(0),
  expiresAt: at(3_600),
  connectedAt: null,
  endedAt: null,
  endReason: null,
  openedHere: true,
  address: null,
  public: false,
  followsServer: false,
  listens: null,
  ssh: null,
});
/** An editor with a one-time name, and a shell with a key. */
const demoLogins = (session: Session): AccessGrant[] => {
  const login = {
    ...newGrant(session),
    ...({ kind: 'ssh', createdAt: at(-900), connectedAt: at(-890), expiresAt: at(27_900) } as const),
  };
  const key = { name: 'laptop', fingerprintEnd: '00000000' };
  return [
    { ...login, ssh: { by: 'name', key: null, connections: 2 } },
    { ...login, id: crypto.randomUUID(), openedHere: false, ssh: { by: 'key', key, connections: 1 } },
  ];
};

/** Answers what the terminal and the ports ask, as the API does for the owner of a session. */
export function accessRoute(
  session: Session,
  method: string,
  { resource = 'access', id: grantId, body }: { resource?: string; id?: string; body?: unknown } = {},
): Response {
  const refusal: AccessRefusal | null =
    session.ownerUserId !== ME.user.id
      ? 'not_owner'
      : session.status === 'archived'
        ? 'session_ended'
        : session.machine?.status === 'running'
          ? null
          : 'machine_not_running';
  if (SHOWN_SSH === 'open' && !DEMO_PAGES.has(session.id)) DEMO_PAGES.set(session.id, demoLogins(session));
  const pages = DEMO_PAGES.get(session.id) ?? [];
  if (method === 'DELETE') {
    if (resource === 'ssh') {
      const rest = pages.filter(({ kind }) => kind !== 'ssh');
      DEMO_PAGES.set(session.id, rest);
      return Response.json({ ended: pages.length - rest.length } satisfies SshEnded);
    }
    const page = pages.find(({ id }) => id === grantId);
    DEMO_PAGES.set(
      session.id,
      pages.filter(({ id }) => id !== grantId),
    );
    return Response.json({ ...page, endedAt: new Date().toISOString(), endReason: 'ended_by_user' });
  }
  if (method === 'GET') {
    const offer = { available: refusal === null, refusal };
    // For a picture of a port whose server stopped.
    const isStopped = sessionStorage.getItem('yoke-demo-server-stopped') !== null;
    return Response.json({
      terminal: offer,
      port: offer,
      page: offer,
      ssh: {
        ...offer,
        names: SHOWN_SSH !== 'keys' && SHOWN_SSH !== 'no-key',
        hasKey: demoKeys.length > 0 && SHOWN_SSH !== 'no-key',
        directory: '/home/yoke/work',
      },
      desktop: { ...offer, mayDrive: refusal === null, watchFirst: false },
      allowedPorts: ['1-65535'],
      publicPages: true,
      listening: refusal || isStopped ? [] : [{ port: 5173, process: 'node' }],
      sshServer: DEMO_SSH,
      grants: refusal ? [] : isStopped ? pages.map((page) => ({ ...page, listens: false })) : pages,
    } satisfies AccessState);
  }
  if (method === 'PATCH') {
    const changed = pages.map((page) =>
      page.id === grantId ? { ...page, public: ChangePage.parse(body).public } : page,
    );
    DEMO_PAGES.set(session.id, changed);
    return Response.json(changed.find(({ id }) => id === grantId));
  }
  if (refusal) {
    const error = { code: 'machine_not_running', message: 'the machine of the session is not running' };
    return Response.json({ error }, { status: 409 });
  }
  const grant = newGrant(session);
  const { id } = grant;
  if (resource === 'ssh') {
    const login: AccessGrant = {
      ...grant,
      kind: 'ssh',
      ssh: { by: 'name', key: null, connections: 0 },
    };
    DEMO_PAGES.set(session.id, [...pages, login]);
    return Response.json(
      {
        grant: login,
        server: DEMO_SSH,
        username: 'y-demo234567demo234567demo234567de',
        directory: '/home/yoke/work',
      } satisfies SshOpened,
      { status: 201 },
    );
  }
  if (resource === 'pages') {
    const { port, label = null, followsServer = false } = OpenPage.parse(body);
    const page: AccessGrant = {
      ...grant,
      kind: 'page',
      port,
      label,
      followsServer,
      listens: true,
      address: `https://${String(port)}-demo234567demo23.ports.example.test/`,
    };
    DEMO_PAGES.set(session.id, [...pages, page]);
    return Response.json(page, { status: 201 });
  }
  const asked = OpenAccess.parse(body);
  if (asked.kind === 'desktop') {
    grant.kind = 'desktop';
    grant.viewOnly = asked.viewOnly;
    grant.clipboard = !asked.viewOnly;
    DEMO_DESKTOPS.set(id, session.id);
  }
  return Response.json(
    {
      grant,
      ticket: 'demo',
      ticketExpiresAt: at(30),
      streamPath: `/api/v1/orgs/acme/sessions/${session.id}/access/${id}/stream`,
    } satisfies AccessOpened,
    { status: 201 },
  );
}

const MACHINE_MS = 84;
const PROMPT = '\x1b[32myoke@machine\x1b[0m:\x1b[34m~/work\x1b[0m$ ';
const COMMANDS: Record<string, string> = {
  help: 'This terminal is made up. Try: ls, git status, pwd, colors, drop, expire, exit',
  colors: [0, 60]
    .map((shift) =>
      ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white']
        .map((name, index) => `\x1b[${String(30 + shift + index)}m${name.padEnd(9)}\x1b[0m`)
        .join(''),
    )
    .join('\r\n'),
  ls: '\x1b[34msrc\x1b[0m  package.json  README.md  \x1b[32mtest.sh\x1b[0m',
  pwd: '/home/yoke/work',
  'git status': [
    'On branch fix/login-redirect',
    'Changes not staged for commit:',
    '        \x1b[31mmodified:   src/login.test.ts\x1b[0m',
    '',
    'no changes added to commit',
  ].join('\r\n'),
};

/** A shell that knows a handful of commands and runs nothing. */
class DemoTerminal extends EventTarget {
  binaryType: BinaryType = 'arraybuffer';
  readyState = 1;
  #line = '';
  #received = 0;

  constructor({ comesBack, replays }: { comesBack: boolean; replays: boolean }) {
    super();
    setTimeout(
      () => {
        this.#frame({
          type: 'ready',
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          // Everything that was typed before the break arrived.
          flow: {
            resumeKey: crypto.randomUUID(),
            received: comesBack ? Number.MAX_SAFE_INTEGER : 0,
            ...(replays && { from: 0 }),
          },
        });
        this.#print(comesBack ? `\r\n${PROMPT}` : PROMPT);
        if (!comesBack) for (const command of ['git status', 'ls']) this.#type(`${command}\r`);
      },
      comesBack ? 7_000 : 300,
    );
  }

  send(data: string | Uint8Array) {
    if (typeof data !== 'string') {
      this.#received += data.length;
      // As if the machine were far away.
      setTimeout(() => {
        this.#type(new TextDecoder().decode(data));
      }, MACHINE_MS);
      return;
    }
    const frame = AccessClientFrame.parse(JSON.parse(data));
    if (frame.type === 'ping') {
      this.#frame({
        type: 'pong',
        id: frame.id,
        received: this.#received,
        machineMs: MACHINE_MS,
        parts: { relayMs: 0.1, runtimeMs: 0.1, answerMs: 4 },
      });
    }
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }

  #type(text: string) {
    for (const key of text) {
      if (key === '\r') this.#run();
      else if (key === '\x7f') {
        if (this.#line !== '') this.#print('\b \b');
        this.#line = this.#line.slice(0, -1);
      } else if (key >= ' ') {
        this.#line += key;
        this.#print(key);
      }
    }
  }

  #run() {
    const command = this.#line.trim();
    this.#line = '';
    this.#print('\r\n');
    if (command === 'exit') this.#end('closed');
    else if (command === 'expire') this.#end('expired');
    // As when the network goes away for a moment.
    else if (command === 'drop') this.close();
    else {
      const said = command.startsWith('echo ') ? command.slice(5) : COMMANDS[command];
      if (said !== undefined) this.#print(`${said}\r\n`);
      else if (command !== '') this.#print(`sh: ${command}: not found\r\n`);
      this.#print(PROMPT);
    }
  }

  #end(reason: AccessEndReason) {
    this.#frame({ type: 'ended', reason });
    this.close();
  }
  #frame(frame: AccessServerFrame) {
    if (this.readyState === 1)
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
  }
  #print(text: string) {
    const { buffer } = new TextEncoder().encode(text);
    if (this.readyState === 1) this.dispatchEvent(new MessageEvent('message', { data: buffer }));
  }
}

export function openDemoTerminal(path: string): AccessSocket {
  const replays = path.includes('replay=');
  return new DemoTerminal({ comesBack: path.includes('resume=') && !replays, replays });
}
