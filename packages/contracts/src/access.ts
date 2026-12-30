import { z } from 'zod';
import { Id, Timestamp, UserRef } from './common.ts';

/**
 * Interactive access to the machine of a session, relayed by the platform (ADR 0018). `terminal`: a
 * shell in the workspace. `port`: one TCP connection to a port of the machine's own 127.0.0.1. `page`:
 * what answers HTTP on such a port, in tabs of the browser that asked, until it is closed (ADR 0024).
 * `desktop`: the screen of the machine, as a VNC connection (ADR 0040).
 */
export const AccessKind = z.enum(['terminal', 'port', 'page', 'desktop']);
export type AccessKind = z.infer<typeof AccessKind>;
/** What a machine is asked for. To it, a page is connections to a port. */
export const MachineAccessKind = AccessKind.exclude(['page']);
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
]);
export type AccessEndReason = z.infer<typeof AccessEndReason>;

/** Why access cannot be opened now. */
export const AccessRefusal = z.enum([
  'permission',
  'not_owner',
  'disabled',
  'port_not_allowed',
  'session_ended',
  'machine_not_running',
  /** The runtime of this machine cannot do it, for example for want of `script`. */
  'not_supported',
  /** This installation has no address for pages. */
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

/** Opens a port as a page. The answer is an `AccessGrant`; `…/pages/<its id>/open` leads to the page. */
export const OpenPage = z.strictObject({
  port: AccessPort,
  /** To tell pages apart. */
  label: z.string().trim().min(1).max(60).optional(),
});
export type OpenPage = z.infer<typeof OpenPage>;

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
  userId: Id,
  /** Null when they are no longer a member of the organization. */
  user: UserRef.nullable(),
  createdAt: Timestamp,
  expiresAt: Timestamp,
  /** When both ends were joined, for a page the first time. */
  connectedAt: Timestamp.nullable(),
  endedAt: Timestamp.nullable(),
  endReason: AccessEndReason.nullable(),
  /** Opened in the sign-in that asks. A page can be seen only there. */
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
export const AccessState = z.object({
  terminal: AccessOffer,
  desktop: DesktopOffer,
  /** Says nothing about single ports. */
  port: AccessOffer,
  /** The same for pages. */
  page: AccessOffer,
  allowedPorts: z.array(PortRange),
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
]);
export type AccessStreamQuery = z.infer<typeof AccessStreamQuery>;

const size = z.number().int().min(1).max(1_000);
const Resize = z.object({ type: z.literal('resize'), cols: size, rows: size });
/** That much output was drawn, in all. */
const Ack = z.object({ type: z.literal('ack'), bytes: ByteCount });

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
  /**
   * Somebody used the desktop with their hands, also one who only watches. Said every few seconds at most.
   * The platform does not read what goes to the machine, and a client asks for new pictures by itself.
   */
  z.object({ type: z.literal('active') }),
]);
export type AccessClientFrame = z.infer<typeof AccessClientFrame>;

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
  z.object({
    type: z.literal('pong'),
    id: z.number().int().nonnegative(),
    received: ByteCount,
    /** The last known round trip from the platform to the machine. */
    machineMs: z.number().nonnegative().nullable(),
  }),
]);
export type AccessServerFrame = z.infer<typeof AccessServerFrame>;

/** Text frames to the machine on the socket that carries the bytes. `ack` only if `opened` said `flow`. */
export const AccessMachineCommand = z.discriminatedUnion('type', [Resize, Ack]);
export type AccessMachineCommand = z.infer<typeof AccessMachineCommand>;
/** Text frames from the machine. `opened` comes before any byte; `failed` instead of it. */
export const AccessMachineFrame = z.discriminatedUnion('type', [
  /** It is still at work on a desktop. As often as it likes before `opened`. */
  z.object({ type: z.literal('preparing'), step: DesktopStep }),
  z.object({
    type: z.literal('opened'),
    /** It keeps to the `window` of `access.open`. Missing from older runtimes, which only stop when the network does. */
    flow: z.boolean().optional(),
  }),
  z.object({ type: z.literal('failed'), problem: DesktopProblem.optional() }),
]);
export type AccessMachineFrame = z.infer<typeof AccessMachineFrame>;

/** The largest frame on either socket. Senders cut longer data into pieces. */
export const MAX_ACCESS_FRAME_BYTES = 1024 * 1024;
