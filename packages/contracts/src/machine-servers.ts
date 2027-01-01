import { z } from 'zod';
import { HarnessKind } from './common.ts';

/**
 * MCP servers that the program of a harness has in its own configuration on the machine of a session, and
 * connects to itself (ADR 0053). They never pass the connector gateway.
 */

/** From which `WORKSPACE_VERSION` on a runtime answers the questions in this file. */
export const MACHINE_SERVERS_SINCE = 3;
export const MAX_MACHINE_SERVERS = 50;

/** A name that every harness takes, and that is the same in the names of its tools. */
export const MachineServerName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/**
 * Whose server it is. `user` and `local`: somebody added it on this machine, for everything or for the
 * directory of the session. `repository`: a file of the workspace names it, which nobody here has chosen.
 */
export const ServerOrigin = z.enum(['user', 'local', 'repository']);
export type ServerOrigin = z.infer<typeof ServerOrigin>;

/** Changes with everything that the definition of a server says. A word for one counts for nothing else. */
export const ServerDigest = z.string().regex(/^[0-9a-f]{64}$/);

export const MachineServerState = z.enum([
  /** No turn has used it yet. The next one does. */
  'new',
  'connected',
  /** It wants a sign-in, which the harness's own program does. */
  'needs_sign_in',
  'failed',
  /** From a repository, and nobody has enabled it: it is not started and not called. */
  'offered',
  /** A connector of the session, or something else of the platform, has the same name and is used instead. */
  'shadowed',
  /** It cannot be used at all. `problem` says why. */
  'refused',
]);
export type MachineServerState = z.infer<typeof MachineServerState>;

export const MachineServer = z.object({
  name: z.string().max(100),
  origin: ServerOrigin,
  /** `stdio`: a program on the machine. The others have an address. */
  transport: z.enum(['stdio', 'http', 'sse', 'ws']),
  /**
   * The address without what may be secret in it, or the program. Of a repository it is the whole command,
   * because somebody has to decide about it.
   */
  target: z.string().max(2_000),
  digest: ServerDigest,
  state: MachineServerState,
  /** Goes after a colon, without a full stop. Null: there is none. */
  problem: z.string().max(500).nullable(),
  /** How many tools it has. Null: not known. */
  tools: z.number().int().nonnegative().nullable(),
});
export type MachineServer = z.infer<typeof MachineServer>;

/** Which of these servers a turn uses. */
export const ServerUse = z.object({
  /** The names of the session's connectors, which win over a server with the same name. */
  taken: z.array(z.string().max(100)).max(500),
  /** Those of repositories: all, or the ones with these digests. Null: they are not even offered. */
  repository: z.union([z.literal('all'), z.array(ServerDigest).max(500)]).nullable(),
});
export type ServerUse = z.infer<typeof ServerUse>;

/** From the harness: the servers of its own configuration, as they are in this turn. All of them. */
export const ServersReported = z.object({
  type: z.literal('servers.reported'),
  servers: z.array(MachineServer).max(MAX_MACHINE_SERVERS),
});

/** What the machine is asked about them. Clients have routes of their own. */
export const MachineServersTask = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('servers'), harness: HarnessKind, use: ServerUse }),
  z.strictObject({
    kind: z.literal('remove_server'),
    harness: HarnessKind,
    name: MachineServerName,
    origin: ServerOrigin.exclude(['repository']),
  }),
]);
export type MachineServersTask = z.infer<typeof MachineServersTask>;

export const MachineServersAnswer = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('servers'), servers: z.array(MachineServer).max(MAX_MACHINE_SERVERS) }),
  z.object({ kind: z.literal('remove_server') }),
]);
export type MachineServersAnswer = z.infer<typeof MachineServersAnswer>;

/** `GET …/sessions/<id>/machine-servers`. */
export const MachineServersView = z.object({
  /** Whether the harness can use any. */
  supported: z.boolean(),
  /** The setting `harness.machineServers`. */
  enabled: z.boolean(),
  /** The machine was asked just now. Otherwise this is what its last turn said. */
  live: z.boolean(),
  servers: z.array(MachineServer),
});
export type MachineServersView = z.infer<typeof MachineServersView>;

/** Enables servers of a repository for the session, exactly as they are now, or takes that back. */
export const PutRepositoryServers = z.strictObject({
  digests: z.array(ServerDigest).min(1).max(MAX_MACHINE_SERVERS),
  enabled: z.boolean(),
});
export type PutRepositoryServers = z.infer<typeof PutRepositoryServers>;

export const RemoveMachineServer = z.strictObject({
  name: MachineServerName,
  origin: ServerOrigin.exclude(['repository']),
});
export type RemoveMachineServer = z.infer<typeof RemoveMachineServer>;

/** What the setting `harness.repositoryServers` says about servers that files of a repository name. */
export const RepositoryServers = z.enum(['ignore', 'offer', 'use']);
export type RepositoryServers = z.infer<typeof RepositoryServers>;
