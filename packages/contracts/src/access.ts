import { z } from 'zod';
import { Id, Timestamp, UserRef } from './common.ts';

/**
 * Interactive access to the machine of a session, relayed by the platform (ADR 0018). `terminal`: a
 * shell in the workspace. `port`: one TCP connection to a port of the machine's own 127.0.0.1. `page`:
 * what answers HTTP on such a port, at an address of its own, until it is closed (ADR 0024, 0038). `ssh`:
 * logins of a person's own SSH programs, until it is closed (ADR 0039). `exec`: one process with pipes or a
 * terminal, which only SSH asks for. `desktop`: the screen of the machine, as a VNC connection (ADR 0040).
 */
export const AccessKind = z.enum(['terminal', 'port', 'page', 'ssh', 'exec', 'desktop']);
export type AccessKind = z.infer<typeof AccessKind>;
/** What a machine is asked for. To it, a page is connections to a port, and SSH is processes and ports. */
export const MachineAccessKind = AccessKind.exclude(['page', 'ssh']);
export type MachineAccessKind = z.infer<typeof MachineAccessKind>;

export const AccessPort = z.number().int().min(1).max(65_535);
/** `3000`, or `8000-8999`. */
export const PortRange = z.string().refine(
  (text) => {
    const [, first, last = first] = /^([1-9]\d{0,4})(?:-([1-9]\d{0,4}))?$/.exec(text) ?? [];
    return first !== undefined && Number(first) <= Number(last) && Number(last) <= 65_535;
  },
  { error: 'must be a port such as 3000 or a range such as 8000-8999' },
);

/** The most ports that a machine reports. */
export const MAX_LISTENING_PORTS = 64;
/** Something on the machine that waits for connections. */
export const ListeningPort = z.object({
  port: AccessPort,
  /** The program, if the runtime may know it. Something in a container often has none. */
  process: z.string().max(64).nullable(),
});
export type ListeningPort = z.infer<typeof ListeningPort>;

/**
 * The browser on the desktop of a machine, which a person and the agent share (ADR 0052). Missing where the
 * machine has none to share.
 */
export const MachineBrowser = z.object({
  /** A person has it. What the agent asks of it waits. */
  held: z.boolean(),
  /** The agent uses it in this turn. Missing on a machine from before it was said. */
  driving: z.boolean().optional(),
  /** What the agent wants a person to do there. Null once it is done, or nobody waits for it any more. */
  asked: z.object({ id: Id, text: z.string().min(1).max(300), at: Timestamp }).nullable(),
  /** The last link that a program opened there. Only its host: the rest of a sign-in link is a secret. */
  opened: z.object({ id: Id, site: z.string().max(300), at: Timestamp }).nullable(),
});
export type MachineBrowser = z.infer<typeof MachineBrowser>;

/** Why access ended. */
export const AccessEndReason = z.enum([
  /** The user closed it, or the shell or the other end of the port did. */
  'closed',
  'expired',
  /** Nobody connected with the ticket in time. */
  'unused',
  /** No bytes in either direction for too long. */
  'idle',
  'ended_by_user',
  'ended_by_admin',
  'session_ended',
  'machine_paused',
  /** Destroyed, failed, or replaced by another one. */
  'machine_stopped',
  'signed_out',
  /** No longer a member, or a role that does not allow it. */
  'permission_lost',
  /** A setting no longer allows it. */
  'disabled',
  /** The machine could not open its side, or lost it. */
  'machine_unreachable',
  /** The machine has no terminal to offer, or nothing listens on the port. */
  'refused_by_machine',
  /** The platform could not check any more whether the access is still allowed, or is restarting. */
  'platform_unavailable',
  /** The server that a page was opened for stopped listening, and did not come back in time. */
  'server_stopped',
]);
export type AccessEndReason = z.infer<typeof AccessEndReason>;

/** Why access cannot be opened now. */
export const AccessRefusal = z.enum([
  'permission',
  'not_owner',
  'disabled',
  /** One-time SSH names are turned off. A key of the person still opens SSH. */
  'names_off',
  'port_not_allowed',
  /** Ports may not be shared with people who are not signed in. */
  'public_not_allowed',
  'session_ended',
  'machine_not_running',
  /** The runtime of this machine cannot do it, for example for want of `script`. */
  'not_supported',
  /** This installation has no address for pages, or for SSH. */
  'not_configured',
]);
export type AccessRefusal = z.infer<typeof AccessRefusal>;

export const OpenAccess = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('terminal') }),
  z.strictObject({ kind: z.literal('port'), port: AccessPort }),
  /** `viewOnly`: to watch. The machine then takes neither keys nor the pointer, nor gives the clipboard. */
  z.strictObject({ kind: z.literal('desktop'), viewOnly: z.boolean().default(false) }),
]);
export type OpenAccess = z.infer<typeof OpenAccess>;

const PageLabel = z.string().trim().min(1).max(60);
/** Opens a port as a page. The answer is an `AccessGrant` with its `address`. */
export const OpenPage = z.strictObject({
  port: AccessPort,
  /** To tell pages apart. */
  label: PageLabel.optional(),
  /** For everybody who has the address. Otherwise for signed-in people who could open it themselves. */
  public: z.boolean().optional(),
  /**
   * For a server that was found on the machine: the page ends by itself soon after the server does. Without
   * it the page stays until somebody closes it.
   */
  followsServer: z.boolean().optional(),
});
export type OpenPage = z.infer<typeof OpenPage>;
export const ChangePage = z.strictObject({ public: z.boolean() });
export type ChangePage = z.infer<typeof ChangePage>;

/** The first part of the host name of a page: its port, for people, and what nobody can guess. */
export const PageName = z.string().regex(/^[1-9]\d{0,4}-[a-z2-7]{16}$/);
export type PageName = z.infer<typeof PageName>;

/** How somebody reaches a session with SSH. Never the name that they log in with. */
export const SshLogin = z.object({
  /** `name`: a one-time name from the product. `key`: a registered key, whose grant is one connection. */
  by: z.enum(['name', 'key']),
  /** Null for a name. */
  key: z.object({ name: z.string(), fingerprintEnd: z.string() }).nullable(),
  /** SSH connections that are open now. */
  connections: z.number().int().nonnegative(),
});
export type SshLogin = z.infer<typeof SshLogin>;

export const AccessGrant = z.object({
  id: Id,
  sessionId: Id,
  /** The machine it is for. Another machine of the session needs another grant. */
  generation: z.number().int().positive(),
  kind: AccessKind,
  /** Null for a terminal and a desktop. */
  port: AccessPort.nullable(),
  /** A desktop that can only be watched. */
  viewOnly: z.boolean(),
  /** A desktop whose clipboard is that of the person, too. */
  clipboard: z.boolean(),
  /** What the person called a page. */
  label: z.string().nullable(),
  /** Where a page is. Null for everything else. It is the same when the port of the session is opened again. */
  address: z.url().nullable(),
  /** A page that everybody with the address can see. */
  public: z.boolean(),
  /** A page that ends by itself once its server is gone for good. */
  followsServer: z.boolean(),
  /** Whether something listens on the port of a page now. Null: the machine cannot tell, or it is no page. */
  listens: z.boolean().nullable(),
  /** Null for everything but SSH. */
  ssh: SshLogin.nullable(),
  userId: Id,
  /** Null when they are no longer a member of the organization. */
  user: UserRef.nullable(),
  createdAt: Timestamp,
  expiresAt: Timestamp,
  /** When both ends were joined, for a page the first time. */
  connectedAt: Timestamp.nullable(),
  endedAt: Timestamp.nullable(),
  endReason: AccessEndReason.nullable(),
  /** Opened in the sign-in that asks. */
  openedHere: z.boolean(),
});
export type AccessGrant = z.infer<typeof AccessGrant>;

export const AccessOpened = z.object({
  grant: AccessGrant,
  /** Works once, within seconds, for the browser that asked. Put it into the query of `streamPath`. */
  ticket: z.string(),
  ticketExpiresAt: Timestamp,
  /** Where to open the WebSocket, without the ticket. */
  streamPath: z.string(),
});
export type AccessOpened = z.infer<typeof AccessOpened>;

/** The key by which a program knows that it reached the right server. */
export const SshHostKey = z.object({ type: z.string(), fingerprint: z.string() });
/** Where SSH programs connect. */
export const SshServer = z.object({ host: z.string(), port: AccessPort, hostKey: SshHostKey });
export type SshServer = z.infer<typeof SshServer>;

/** A way in for the person's own SSH programs, until it ends. */
export const SshOpened = z.object({
  grant: AccessGrant,
  server: SshServer,
  /** Enough to log in, so it is a secret. Given out once. */
  username: z.string(),
  /** Where logins start on the machine. Null while it is not known. */
  directory: z.string().nullable(),
});
export type SshOpened = z.infer<typeof SshOpened>;

/** How many ways in were ended at once. */
export const SshEnded = z.object({ ended: z.number().int().nonnegative() });
export type SshEnded = z.infer<typeof SshEnded>;

/** A public key of a person. With it, the ID of a session is the name to log in with. */
export const SshKey = z.object({
  id: Id,
  name: z.string(),
  type: z.string(),
  fingerprint: z.string(),
  createdAt: Timestamp,
  lastUsedAt: Timestamp.nullable(),
});
export type SshKey = z.infer<typeof SshKey>;
export const SshKeyList = z.object({ items: z.array(SshKey) });
export type SshKeyList = z.infer<typeof SshKeyList>;
export const AddSshKey = z.strictObject({
  /** Missing: the comment at the end of the key. */
  name: z.string().trim().min(1).max(80).optional(),
  /** One line, as in `~/.ssh/id_ed25519.pub`. */
  publicKey: z.string().trim().min(1).max(8_000),
});
export type AddSshKey = z.infer<typeof AddSshKey>;

/** Whether the caller could open this kind of access now. */
export const AccessOffer = z.object({ available: z.boolean(), refusal: AccessRefusal.nullable() });
export type AccessOffer = z.infer<typeof AccessOffer>;
export const DesktopOffer = AccessOffer.extend({
  /** Whether the caller may use keyboard and pointer. If not, `available` is about watching. */
  mayDrive: z.boolean(),
  /** Opens as something to watch, although the caller may drive. */
  watchFirst: z.boolean(),
});
export type DesktopOffer = z.infer<typeof DesktopOffer>;
export const SshOffer = AccessOffer.extend({
  /** Whether the product gives out one-time names. If not, only a key of the person opens SSH. */
  names: z.boolean(),
  /** Whether the caller has registered a key. */
  hasKey: z.boolean(),
  /** Where logins start on the machine. Null while it is not known, or without SSH. */
  directory: z.string().nullable(),
});
export type SshOffer = z.infer<typeof SshOffer>;
export const AccessState = z.object({
  terminal: AccessOffer,
  desktop: DesktopOffer,
  /** Says nothing about single ports. */
  port: AccessOffer,
  /** The same for pages. */
  page: AccessOffer,
  ssh: SshOffer,
  allowedPorts: z.array(PortRange),
  /** Whether a page may be for everybody who has its address. */
  publicPages: z.boolean(),
  /** What listens on the machine now, as far as its runtime can tell. */
  listening: z.array(ListeningPort),
  /** Null when this installation has none. */
  sshServer: SshServer.nullable(),
  /** Access to this session that has not ended, whoever has it. */
  grants: z.array(AccessGrant),
});
export type AccessState = z.infer<typeof AccessState>;

/** Counted over the whole life of a terminal, across the connections of its browser. */
const ByteCount = z.number().int().nonnegative();

/**
 * How much output of a terminal may be on its way without word that it was drawn. The machine sends no
 * more until then, so a flood stops soon after Ctrl+C. Still 1 MB/s at a round trip of 300 ms.
 */
export const TERMINAL_WINDOW_BYTES = 512 * 1024;
/** Senders of `ack` need not do it for less than this. */
export const TERMINAL_ACK_BYTES = TERMINAL_WINDOW_BYTES / 8;
/** The same for a desktop, where one full screen can be larger than the window of a terminal. */
export const DESKTOP_WINDOW_BYTES = 2 * 1024 * 1024;

/** What a machine does before it can show its desktop. */
export const DesktopStep = z.enum(['installing', 'starting']);
export type DesktopStep = z.infer<typeof DesktopStep>;
/** Why a machine has no desktop to show. */
export const DesktopProblem = z.enum([
  /** Neither the programs nor a way to install them, as on a system without `apt-get`. */
  'unsupported_system',
  'no_space',
  'install_failed',
  'start_failed',
]);
export type DesktopProblem = z.infer<typeof DesktopProblem>;

/**
 * The query of an access stream. Everything but the ticket came later (ADR 0030): a browser without `flow`
 * gets no window and cannot come back.
 */
export const AccessStreamQuery = z.union([
  z.object({ ticket: z.string().min(20).max(200), flow: z.literal('1').optional() }),
  z.object({
    /** Takes the place of the connection that the terminal lost. From the last `ready`. */
    resume: z.string().min(20).max(200),
    /** How much output arrived before. It goes on from there. */
    from: z
      .string()
      .regex(/^\d{1,15}$/)
      .transform(Number),
  }),
  z.object({
    resume: z.string().min(20).max(200),
    /** The page was loaded again and has nothing: it gets the newest output first, as much as is kept. */
    replay: z.literal('1'),
  }),
]);
export type AccessStreamQuery = z.infer<typeof AccessStreamQuery>;

const size = z.number().int().min(1).max(1_000);
const Resize = z.object({ type: z.literal('resize'), cols: size, rows: size });
/** That much output was drawn, in all. */
const Ack = z.object({ type: z.literal('ack'), bytes: ByteCount });

/**
 * From who uses a desktop: takes the shared browser from the agent, or gives it back, which also says that
 * what the agent asked for is done. It ends with the connection.
 */
const Hold = z.object({ type: z.literal('hold'), held: z.boolean() });

/**
 * Text frames of the browser on the access stream. Binary frames are the bytes themselves, in both
 * directions, and are never read by the platform.
 */
export const AccessClientFrame = z.discriminatedUnion('type', [
  Resize,
  z.object({ type: z.literal('close') }),
  Ack,
  /** Asks how long the way is. */
  z.object({ type: z.literal('ping'), id: z.number().int().nonnegative() }),
  /** No more input for a process. */
  z.object({ type: z.literal('eof') }),
  /**
   * Somebody used the desktop with their hands, also one who only watches. Said every few seconds at most.
   * The platform does not read what goes to the machine, and a client asks for new pictures by itself.
   */
  z.object({ type: z.literal('active') }),
  Hold,
]);
export type AccessClientFrame = z.infer<typeof AccessClientFrame>;

/** How a process ended. `signal` is without the `SIG`. */
const ProcessExit = z.object({
  type: z.literal('exit'),
  code: z.number().int().nullable(),
  signal: z.string().nullable(),
});

const Delay = z.number().nonnegative().nullable();
/** Time that is not distance, in milliseconds, as a median of what happened last. Null while it is not known. */
export const AccessDelays = z.object({
  /** From the arrival of bytes at the platform until they are on their way again. */
  relayMs: Delay,
  /** The same in the runtime on the machine. */
  runtimeMs: Delay,
  /** What the shell takes to echo a key, or the screen of a desktop to answer a question. */
  answerMs: Delay,
});
export type AccessDelays = z.infer<typeof AccessDelays>;

/** Text frames to the browser. After `ended` the stream closes. */
export const AccessServerFrame = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('ready'),
    expiresAt: Timestamp,
    /** For a browser that asked for it: it has to send `ack`, and may come back after a break. */
    flow: z
      .object({
        /** Works once, for the same sign-in. */
        resumeKey: z.string(),
        /** How much of the input arrived. What was sent after it was lost, and has to be sent again. */
        received: ByteCount,
        /** After a `replay`: how much output came before what follows now. */
        from: ByteCount.optional(),
      })
      .optional(),
  }),
  /** Before `ready`, for a desktop that takes a while. */
  z.object({ type: z.literal('preparing'), step: DesktopStep }),
  z.object({
    type: z.literal('ended'),
    reason: AccessEndReason,
    /** For a desktop with `refused_by_machine`. */
    problem: DesktopProblem.optional(),
  }),
  ProcessExit,
  z.object({
    type: z.literal('pong'),
    id: z.number().int().nonnegative(),
    received: ByteCount,
    /** The last known round trip from the platform to the machine. */
    machineMs: z.number().nonnegative().nullable(),
    /** What the two ends add to the distance. Missing from an older api. */
    parts: AccessDelays.optional(),
  }),
]);
export type AccessServerFrame = z.infer<typeof AccessServerFrame>;

/** What an `exec` runs. It comes first on its socket, and is stored nowhere. */
export const ProcessStart = z.object({
  type: z.literal('start'),
  /** Null: the shell itself. */
  command: z
    .string()
    .max(256 * 1024)
    .nullable(),
  /** `sftp`: the runtime's own, instead of a command. */
  subsystem: z.enum(['sftp']).nullable(),
  /** Null: pipes. */
  pty: z.object({ cols: size, rows: size, term: z.string().max(64) }).nullable(),
});
export type ProcessStart = z.infer<typeof ProcessStart>;

/**
 * Text frames to the machine on the socket that carries the bytes. `ack` only if `opened` said `flow`,
 * `measure` only if it said `measures`,
 * `start` and `eof` only for an `exec`, `hold` only for a desktop that is more than watched.
 */
export const AccessMachineCommand = z.discriminatedUnion('type', [
  Resize,
  Ack,
  ProcessStart,
  z.object({ type: z.literal('eof') }),
  Hold,
  /** Asks for `measured`. */
  z.object({ type: z.literal('measure') }),
]);
export type AccessMachineCommand = z.infer<typeof AccessMachineCommand>;
/** The first byte of every binary frame that an `exec` sends says where the rest comes from. */
export const PROCESS_STREAM = { stdout: 1, stderr: 2 } as const;

/**
 * Text frames from the machine. `opened` comes before any byte; `failed` instead of it. `exit` comes after
 * the last byte of an `exec`.
 */
export const AccessMachineFrame = z.discriminatedUnion('type', [
  /** It is still at work on a desktop. As often as it likes before `opened`. */
  z.object({ type: z.literal('preparing'), step: DesktopStep }),
  z.object({
    type: z.literal('opened'),
    /** It keeps to the `window` of `access.open`. Missing from older runtimes, which only stop when the network does. */
    flow: z.boolean().optional(),
    /** It answers `measure`. Missing from older runtimes. */
    measures: z.boolean().optional(),
  }),
  AccessDelays.omit({ relayMs: true }).extend({ type: z.literal('measured') }),
  z.object({ type: z.literal('failed'), problem: DesktopProblem.optional() }),
  ProcessExit,
]);
export type AccessMachineFrame = z.infer<typeof AccessMachineFrame>;

/** The largest frame on either socket. Senders cut longer data into pieces. */
export const MAX_ACCESS_FRAME_BYTES = 1024 * 1024;
