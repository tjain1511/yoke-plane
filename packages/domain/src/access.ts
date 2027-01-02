import type {
  AccessEndReason,
  AccessKind,
  AccessRefusal,
  MachineStatus,
  SessionStatus,
} from '@yoke/contracts';
import { type Actor, allows, can, canAccessSession } from './permissions.ts';
import { coversPorts } from './ports.ts';
import { afterServer } from './page-servers.ts';
import type { ResolvedSettings } from './settings.ts';

/** How long a browser has to connect with its ticket. */
export const ACCESS_TICKET_SECONDS = 30;
/** Grants of one session that are open at the same time. */
export const MAX_OPEN_GRANTS = 20;

type AccessSettings = Pick<
  ResolvedSettings,
  | 'access.terminalEnabled'
  | 'access.portForwardingEnabled'
  | 'access.allowedPorts'
  | 'access.publicPortsEnabled'
  | 'access.sshEnabled'
  | 'access.sshNamesEnabled'
  | 'access.adminsMayOpen'
  | 'access.desktopEnabled'
  | 'access.desktopControl'
  | 'access.desktopClipboard'
  | 'access.desktopWatching'
>;

export interface AccessRequest {
  actor: Actor;
  session: { ownerUserId: string; projectId: string; status: SessionStatus };
  machine: { status: MachineStatus; access: readonly AccessKind[] | null } | undefined;
  settings: AccessSettings;
  kind: AccessKind;
  /** Leave it out to ask about ports in general. */
  port?: number | null;
  /** For a page that everybody with its address can see. */
  isPublic?: boolean;
  /** A desktop to watch only. */
  viewOnly?: boolean;
  /** SSH with a one-time name, not with a key of the person. */
  byName?: boolean;
}

/** The settings that all have to be on for a kind of access. */
export const ACCESS_SWITCHES = {
  terminal: ['access.terminalEnabled'],
  port: ['access.portForwardingEnabled'],
  page: ['access.portForwardingEnabled'],
  // A shell is a shell, whichever program shows it.
  ssh: ['access.sshEnabled', 'access.terminalEnabled'],
  exec: ['access.sshEnabled', 'access.terminalEnabled'],
  desktop: ['access.desktopEnabled'],
} as const satisfies Record<AccessKind, readonly (keyof AccessSettings)[]>;
const hasPort = (kind: AccessKind): boolean => kind === 'port' || kind === 'page';
/** What the machine has to be able to do for it. */
const MACHINE_KINDS: Partial<Record<AccessKind, AccessKind>> = { page: 'port', ssh: 'exec' };

/** Whether they may do on the machine what its owner may. */
const mayUse = ({ actor, session, settings }: AccessRequest): boolean =>
  canAccessSession(actor, session, 'session.access') ||
  (settings['access.adminsMayOpen'].value &&
    can(actor.role, 'access.manage') &&
    canAccessSession(actor, session, false));
/** To watch a desktop takes no more than to read the session, where a setting says so. */
const mayWatch = ({ actor, session, settings, kind, viewOnly }: AccessRequest): boolean =>
  kind === 'desktop' &&
  viewOnly === true &&
  settings['access.desktopWatching'].value &&
  canAccessSession(actor, session, false);

/** Why somebody may not have this access now, or null. The lasting reasons come first. */
export function accessRefusal(request: AccessRequest): AccessRefusal | null {
  const {
    actor,
    session,
    machine,
    settings,
    kind,
    port = null,
    isPublic = false,
    viewOnly = false,
    byName = false,
  } = request;
  if (!mayWatch(request)) {
    if (!allows(actor, 'session.access')) return 'permission';
    if (!mayUse(request)) return 'not_owner';
  }
  if (ACCESS_SWITCHES[kind].some((key) => !settings[key].value)) return 'disabled';
  if (byName && !settings['access.sshNamesEnabled'].value) return 'names_off';
  if (kind === 'desktop' && !viewOnly && settings['access.desktopControl'].value === 'watch_only') {
    return 'disabled';
  }
  if (isPublic && !settings['access.publicPortsEnabled'].value) return 'public_not_allowed';
  if (hasPort(kind) && port !== null && !coversPorts(settings['access.allowedPorts'].value, String(port))) {
    return 'port_not_allowed';
  }
  if (session.status !== 'open') return 'session_ended';
  if (machine?.status !== 'running') return 'machine_not_running';
  return machine.access?.includes(MACHINE_KINDS[kind] ?? kind) ? null : 'not_supported';
}

/** An open grant, and everything that it depends on, as it is now. */
export interface GrantFacts {
  now: Date;
  grant: {
    expiresAt: Date;
    endReason: AccessEndReason | null;
    machineId: string;
    /** It was opened with the clipboard of a desktop. */
    clipboard?: boolean;
    /** Of a page. */
    followsServer?: boolean;
    serverGoneAt?: Date | null;
  };
  /** The browser it was opened in is still signed in. */
  signedIn: boolean;
  /** Undefined when the user is no longer a member. */
  request:
    | (Omit<AccessRequest, 'machine'> & {
        machine: (NonNullable<AccessRequest['machine']> & { id: string }) | undefined;
      })
    | undefined;
}

/** Why an open grant has to end now, or null while it may go on. */
export function accessEnd({ now, grant, signedIn, request }: GrantFacts): AccessEndReason | null {
  if (grant.endReason) return grant.endReason;
  if (now >= grant.expiresAt) return 'expired';
  if (!signedIn) return 'signed_out';
  if (!request) return 'permission_lost';
  const refusal = accessRefusal(request);
  switch (refusal) {
    case 'permission':
      return 'permission_lost';
    case 'not_owner':
      // An admin who could open it because of a setting.
      return can(request.actor.role, 'access.manage') ? 'disabled' : 'permission_lost';
    case 'disabled':
    case 'names_off':
    case 'port_not_allowed':
    case 'public_not_allowed':
    case 'not_configured':
      return 'disabled';
    case 'session_ended':
      return 'session_ended';
    case 'machine_not_running':
      return ['pausing', 'paused', 'resuming'].includes(request.machine?.status ?? '')
        ? 'machine_paused'
        : 'machine_stopped';
    case 'not_supported':
      return 'machine_unreachable';
    case null:
      if (grant.clipboard && !request.settings['access.desktopClipboard'].value) return 'disabled';
      if (request.machine?.id !== grant.machineId) return 'machine_stopped';
      return isServerOver(grant, now) ? 'server_stopped' : null;
  }
}

const isServerOver = ({ followsServer = false, serverGoneAt = null }: GrantFacts['grant'], now: Date) =>
  afterServer({ followsServer, serverGoneAt, isPublic: false }, now) === 'end';

/** Neither can outlast the machine: access never moves its deadline. */
export const accessExpiry = (now: Date, maxGrantSeconds: number, lifetimeDeadlineAt: Date): Date =>
  new Date(Math.min(now.getTime() + maxGrantSeconds * 1000, lifetimeDeadlineAt.getTime()));

// eslint-disable-next-line no-control-regex
const REPLY = /^(?:\x1b\[[?>]?[\d;]*[Rcn]|\x1b\[[IO]|\x1b\](?:\d+;)[^\x07\x1b]*(?:\x07|\x1b\\))+$/;

/**
 * Whether bytes from a terminal are only what the terminal says by itself: answers to questions of a
 * program, and changes of focus. Nobody typed them, so they are no activity.
 */
export const isTerminalReply = (text: string): boolean => text.length <= 256 && REPLY.test(text);
