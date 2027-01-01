import { z } from 'zod';
import { HarnessKind, Id, Timestamp } from './common.ts';
import { ConnectorSignInStatus } from './connector-sign-ins.ts';

/**
 * Connectors that the vendor's own program in a session connects to, instead of the gateway: for MCP
 * servers that only admit official clients (ADR 0053). A person signs in once for each harness, with that
 * program in the sign-in service, and all their sessions with the harness use it.
 */

/** A port on the machine of whoever signs in. Nothing has to listen there: the address is copied. */
export const CallbackPort = z.number().int().min(1_024).max(65_535);
const ANTIGRAVITY_PAGE = 'https://antigravity.google/oauth-callback';
/** Antigravity does not: it always uses a page of its vendor, which shows a code. */
export const waitsAtPort = (harness: HarnessKind): boolean => harness !== 'antigravity';
/** What a client has to be registered with at the server, for the program of a harness. */
export const harnessRedirectAddress = (harness: HarnessKind, port: number, path = '/callback'): string =>
  waitsAtPort(harness) ? `http://localhost:${String(port)}${path}` : ANTIGRAVITY_PAGE;

/** How the caller is signed in for the sessions of one harness. Never holds a token. */
export const ConnectorHarnessView = z.object({
  harness: HarnessKind,
  /** `sign_in_again`: the sign-in ended at the server and could not be renewed. */
  status: ConnectorSignInStatus,
  signedInAt: Timestamp.nullable(),
  /** The path in the redirect address of its program, where that is not `/callback`. */
  callbackPath: z
    .string()
    .regex(/^\/[\w/-]+$/)
    .optional(),
});
export type ConnectorHarnessView = z.infer<typeof ConnectorHarnessView>;

export const StartConnectorHarnessSignIn = z.strictObject({ harness: HarnessKind });
export type StartConnectorHarnessSignIn = z.infer<typeof StartConnectorHarnessSignIn>;

export const ConnectorHarnessSignInStart = z.object({
  id: Id,
  /** A page of the connector's server. What the browser shows in the end is the answer. */
  authorizationUrl: z.url({ protocol: /^https?$/ }),
  expiresAt: Timestamp,
});
export type ConnectorHarnessSignInStart = z.infer<typeof ConnectorHarnessSignInStart>;

const RETURN_PAGES = ['http://localhost', 'http://127.0.0.1'];
function isReturnAddress(text: string): boolean {
  const url = URL.parse(text);
  // The page of Antigravity shows the code by itself, without an address.
  if (!url) return !text.includes('://');
  const isPage =
    RETURN_PAGES.includes(`${url.protocol}//${url.hostname}`) ||
    `${url.origin}${url.pathname}` === ANTIGRAVITY_PAGE;
  return isPage && (url.searchParams.has('code') || url.searchParams.has('error'));
}

/**
 * What the browser shows in the end: for most harnesses an address at which nothing opens, for Antigravity a
 * page with a code. Holds a one-time code.
 */
const ReturnAddress = z
  .string()
  .trim()
  .min(1)
  .max(4_000)
  .regex(/^[\x21-\x7e]+$/, 'must be one address or code, without spaces')
  .refine(isReturnAddress, {
    error: 'must be the address that starts with http://localhost and has a code in it, or the code',
  });
export const FinishConnectorHarnessSignIn = z.strictObject({ returnAddress: ReturnAddress });
export type FinishConnectorHarnessSignIn = z.infer<typeof FinishConnectorHarnessSignIn>;

/** What an address says about itself when somebody asks without signing in. */
export const ConnectorAddressKind = z.enum([
  /** It answers without a sign-in. */
  'open',
  /** People sign in, and its server has a way for applications to register themselves. */
  'sign_in',
  /** People sign in, and somebody has to register an application there first. */
  'own_application',
  /** It wants something, and does not say what in a way that is known here. */
  'unknown',
  'unreachable',
]);
export type ConnectorAddressKind = z.infer<typeof ConnectorAddressKind>;
export const CheckConnectorAddress = z.strictObject({
  url: z.url({ protocol: /^https?$/ }).max(2_000),
});
export const ConnectorAddressCheck = z.object({ kind: ConnectorAddressKind });
export type ConnectorAddressCheck = z.infer<typeof ConnectorAddressCheck>;

// ------------------------------------------------------------------ Keeping a sign-in of a machine

/** In which configuration of the harness's program it is: that of the turns, or that of a plain terminal. */
export const SignInPlace = z.enum(['harness', 'terminal']);
export type SignInPlace = z.infer<typeof SignInPlace>;

/** An MCP server with a sign-in that somebody made by hand on the machine of a session. */
export const MachineSignIn = z.object({
  name: z.string().max(100),
  url: z.string().max(2_000),
  place: SignInPlace,
  /**
   * Why it cannot be kept. `not_renewable`: it ends soon, and nothing renews it. `needs_more`: the server
   * gets more than an address there, for example a header. Null: it can be.
   */
  problem: z.enum(['not_renewable', 'needs_more']).nullable(),
});
export type MachineSignIn = z.infer<typeof MachineSignIn>;

export const MachineSignIns = z.object({ items: z.array(MachineSignIn).max(100) });
export type MachineSignIns = z.infer<typeof MachineSignIns>;

/** Keeps one of them for all sessions of its person with the same harness. */
export const KeepMachineSignIn = z.strictObject(MachineSignIn.omit({ problem: true }).shape);
export type KeepMachineSignIn = z.infer<typeof KeepMachineSignIn>;
export const KeptMachineSignIn = z.object({
  connectorId: Id,
  /** Whether there was no connector for the address yet. */
  created: z.boolean(),
});
export type KeptMachineSignIn = z.infer<typeof KeptMachineSignIn>;

// ------------------------------------------------------------------ Between the control plane and a machine

/** What the harness's program needs to call the server. A secret. It cannot be renewed with it. */
const ServerCredential = z.string().min(1).max(100_000);

/** Counts how often a sign-in was made or renewed. */
const SignInVersion = z.number().int().nonnegative();

export const TurnConnector = z.object({
  id: Id,
  name: z.string().max(100),
  url: z.string().max(2_000),
  /** Null: the server wants none. */
  credential: ServerCredential.nullable(),
  version: SignInVersion,
  /** When the credential ends. Null: never, as far as is known. */
  expiresAt: Timestamp.nullable(),
});
export type TurnConnector = z.infer<typeof TurnConnector>;
export const MAX_TURN_CONNECTORS = 50;

/** From the runtime, during a turn: the server refused the credential, or it ends soon. */
export const ConnectorCredentialRequest = z.object({
  type: z.literal('connector.request'),
  turnId: Id,
  requestId: Id,
  connectorId: Id,
  /** The one that is there. Another one is wanted. */
  version: SignInVersion,
  /** The server did not take it. Otherwise it is about to end. */
  refused: z.boolean(),
});
export type ConnectorCredentialRequest = z.infer<typeof ConnectorCredentialRequest>;
export const ConnectorCredentialResult = z.object({
  type: z.literal('connector.result'),
  requestId: Id,
  result: z.discriminatedUnion('ok', [
    z.object({
      ok: z.literal(true),
      ...TurnConnector.pick({ version: true, expiresAt: true }).shape,
      credential: ServerCredential,
    }),
    /** `ended`: nobody but the person can help. Otherwise it may work in a while. */
    z.object({ ok: z.literal(false), ended: z.boolean(), error: z.string() }),
  ]),
});
export type ConnectorCredentialResult = z.infer<typeof ConnectorCredentialResult>;

/** From the harness: which of these connectors it could not connect to. Empty: all of them work. */
export const ConnectorsReported = z.object({
  type: z.literal('connectors.reported'),
  missing: z
    .array(
      z.object({
        id: Id,
        code: z.enum(['sign_in_required', 'unavailable']),
        reason: z.string().max(1_000),
      }),
    )
    .max(MAX_TURN_CONNECTORS),
});
export type ConnectorsReported = z.infer<typeof ConnectorsReported>;

// ------------------------------------------------------------------ Between the api and the sign-in service

const RemoteServer = z.strictObject({ name: z.string().min(1).max(100), url: z.url().max(2_000) });
export type RemoteServer = z.infer<typeof RemoteServer>;

/** What the harness's program keeps of a sign-in to one MCP server, and nothing else of it. A secret. */
const KeptCredential = z.string().min(1).max(100_000);

/** A tool as the harness's program lists it: without a description or a schema. */
export const ServerTool = z.object({
  name: z.string().min(1).max(200),
  annotations: z.record(z.string(), z.unknown()).optional(),
});
export type ServerTool = z.infer<typeof ServerTool>;

/**
 * How the program introduces itself to a server that it does not know yet. Without a client it registers
 * itself. Holds a secret. Only to start with: what it keeps of a sign-in has the client in it.
 */
export const ServerOAuth = z.strictObject({
  client: z
    .strictObject({
      clientId: z.string().min(1).max(1_000),
      clientSecret: z.string().min(1).max(4_000).nullable(),
      callbackPort: CallbackPort.nullable(),
    })
    .nullable(),
  /** Empty: those that the server names. */
  scopes: z.array(z.string()).max(100),
});
export type ServerOAuth = z.infer<typeof ServerOAuth>;

/** Answered with `ServerSignInStarted`. */
export const ServerSignInStart = z.strictObject({
  harness: HarnessKind,
  server: RemoteServer,
  oauth: ServerOAuth.optional(),
});
export const ServerSignInStarted = ConnectorHarnessSignInStart.omit({ id: true });
export type ServerSignInStarted = z.infer<typeof ServerSignInStarted>;
export const ServerSignInFinish = FinishConnectorHarnessSignIn;
export const ServerSignInDone = z.object({ credential: KeptCredential });
export type ServerSignInDone = z.infer<typeof ServerSignInDone>;

/** Answered with `ServerSignInDone`, or with 422 and `SignInServiceProblem`: `refused` when it has ended. */
export const ServerRenewal = z.strictObject({
  harness: HarnessKind,
  server: RemoteServer,
  credential: KeptCredential,
});
export type ServerRenewal = z.infer<typeof ServerRenewal>;

/** Answered with `ServerTools`. */
export const ServerToolsRequest = z.strictObject({
  harness: HarnessKind,
  server: RemoteServer,
  credential: KeptCredential.nullable(),
});
export type ServerToolsRequest = z.infer<typeof ServerToolsRequest>;
export const ServerTools = z.object({ tools: z.array(ServerTool).max(1_000) });
export type ServerTools = z.infer<typeof ServerTools>;
