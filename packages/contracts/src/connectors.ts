import { z } from 'zod';
import { ConnectorIds, HarnessKind, Id, Timestamp, ToolEffect } from './common.ts';
import { ConnectorSignInStatus } from './connector-sign-ins.ts';
import { CallbackPort, ConnectorHarnessView } from './harness-connectors.ts';
import { PermissionMode } from './modes.ts';
import { CredentialView } from './providers.ts';

/**
 * Names a connector in the tools the agent sees: `<connector>__<tool>`. Never changes. Without an
 * underscore, so that the first `__` always ends it.
 */
export const ConnectorName = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/, {
  error: 'use 1 to 24 lower-case letters, digits and inner hyphens',
});

/** `stdio`: a command that the gateway runs. Shared ones only, with `YOKE_ALLOW_STDIO_CONNECTORS`. */
export const ConnectorTransport = z.enum(['http', 'stdio']);
export type ConnectorTransport = z.infer<typeof ConnectorTransport>;

/**
 * How the connector is signed in to. `oauth`: people sign in at the connector's own server, for
 * connectors with an address only. For a command it answers `not_implemented`.
 */
export const ConnectorAuth = z.enum(['none', 'static_header', 'bearer_token', 'oauth']);
export type ConnectorAuth = z.infer<typeof ConnectorAuth>;

/** `organization`: every member may use it. `personal`: only the user who added it. */
export const ConnectorScope = z.enum(['organization', 'personal']);
export type ConnectorScope = z.infer<typeof ConnectorScope>;

/** A disabled connector stays in the sessions that have it, but every call is refused. */
export const ConnectorStatus = z.enum(['active', 'disabled']);
export type ConnectorStatus = z.infer<typeof ConnectorStatus>;

/** `per_user`: everybody adds their own credential. `shared`: all calls use the organization's. */
export const ConnectorCredentialMode = z.enum(['per_user', 'shared']);
export type ConnectorCredentialMode = z.infer<typeof ConnectorCredentialMode>;

/** A lock keeps users from loosening a rule, so there is nothing to lock in `allow`. */
const LOCKED_OPEN = { path: ['locked'], error: 'only `ask` and `deny` can be locked' };

/** What happens to tools without a rule of their own. */
export const ConnectorPolicy = z.strictObject({
  defaultEffect: ToolEffect,
  /** Allows tools that the server marks as read-only. The mark is the server's own claim. */
  allowReadOnly: z.boolean(),
  /** Users can only make the effect stricter for themselves, for every tool. */
  locked: z.boolean(),
});
export type ConnectorPolicy = z.infer<typeof ConnectorPolicy>;
const CheckedPolicy = ConnectorPolicy.refine(
  ({ locked, defaultEffect }) => !locked || defaultEffect !== 'allow',
  LOCKED_OPEN,
);

const RESERVED_HEADERS = [
  'accept',
  'connection',
  'content-length',
  'content-type',
  'host',
  'transfer-encoding',
];
const HeaderName = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,100}$/)
  .refine((name) => !RESERVED_HEADERS.includes(name.toLowerCase()) && !/^mcp-/i.test(name), {
    error: 'this header belongs to the protocol',
  });
const VariableName = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]{0,99}$/)
  .refine((name) => !['PATH', 'HOME'].includes(name) && !/^(NODE_OPTIONS|LD_|DYLD_)/.test(name), {
    error: 'this variable cannot be set',
  });

const common = {
  name: ConnectorName,
  displayName: z.string().trim().min(1).max(120),
  scope: ConnectorScope,
  credentialMode: ConnectorCredentialMode.default('per_user'),
  /** When left out: the effect in the setting `connector.defaultEffect`, and nothing else. */
  policy: CheckedPolicy.optional(),
};

/** The MCP server of a plugin that a connector is for, by the plugin's name for it. */
export const ConnectorPlugin = z.object({ id: Id, name: z.string(), server: z.string() });
export type ConnectorPlugin = z.infer<typeof ConnectorPlugin>;

const HttpConnector = z.strictObject({
  ...common,
  transport: z.literal('http'),
  /** Everybody who may use the connector can read it, so it must not contain a secret. */
  url: z
    .url({ protocol: /^https?$/, error: 'must be an http(s) URL' })
    .max(2_000)
    .refine(
      (url) => {
        // The check before this one has already said what is wrong with it.
        if (!URL.canParse(url)) return true;
        const { username, password, hash } = new URL(url);
        return username === '' && password === '' && hash === '';
      },
      { error: 'must not contain a user name, a password or a fragment' },
    ),
  auth: ConnectorAuth,
  /** The header that carries the credential. Required for `static_header`, and only for it. */
  headerName: HeaderName.optional(),
  /**
   * For a server that a plugin has at an address. Sessions then have the connector while they have the
   * plugin, and never by itself. `url` and `scope` have to be those of the plugin: its own person's for a
   * personal plugin, and otherwise the organization's. Adding a plugin makes these connectors already.
   * `replace` puts this one in the place of the one that is there, for another way to sign in: everybody's
   * credentials for that one are deleted.
   */
  plugin: z
    .strictObject({
      id: Id,
      server: z.string().min(1).max(100),
      replace: z.boolean().optional(),
    })
    .optional(),
  /**
   * The program of these harnesses connects to the server itself, and the gateway does not. For servers
   * that only admit official clients. Needs the setting `connector.allowHarness`.
   */
  harnesses: z
    .array(HarnessKind)
    .min(1)
    .refine((kinds) => new Set(kinds).size === kinds.length, { error: 'must not name a harness twice' })
    .optional(),
});

const StdioConnector = z.strictObject({
  ...common,
  transport: z.literal('stdio'),
  command: z.string().min(1).max(500),
  /** Everybody who may use the connector can read them, so they must not contain a secret. */
  args: z.array(z.string().max(2_000)).max(50).default([]),
  /** Not for secrets. The command gets these, PATH and a HOME of its own, and nothing else. */
  environment: z.record(VariableName, z.string().max(2_000)).default({}),
  auth: z.enum(['none', 'bearer_token', 'oauth']),
  /** The variable that carries the credential. Required for `bearer_token`, and only for it. */
  credentialVariable: VariableName.optional(),
});

/** Names that the harnesses use for servers and tools of their own. */
export const NAMES_OF_HARNESSES: readonly string[] = ['yoke', ...HarnessKind.options];

function refuseForHarness(input: z.infer<typeof HttpConnector>, context: z.RefinementCtx): void {
  const refuse = (path: string, message: string) => {
    context.addIssue({ code: 'custom', path: [path], message });
  };
  if (input.auth !== 'none' && input.auth !== 'oauth') {
    refuse('auth', 'a connector of a harness is signed in to by people, or not at all');
  }
  if (input.credentialMode === 'shared') {
    refuse('credentialMode', 'everybody signs in to a connector of a harness for themselves');
  }
  if (input.plugin) refuse('plugin', 'a server of a plugin cannot be a connector of a harness');
  if (NAMES_OF_HARNESSES.includes(input.name)) refuse('name', 'this name is used by the platform');
}

export const CreateConnector = z
  .discriminatedUnion('transport', [HttpConnector, StdioConnector])
  .superRefine((input, context) => {
    const require = (path: string, expected: boolean, present: boolean) => {
      if (expected === present) return;
      const message = expected ? 'required for this kind of sign-in' : 'not used by this kind of sign-in';
      context.addIssue({ code: 'custom', path: [path], message });
    };
    if (input.transport === 'http') {
      require('headerName', input.auth === 'static_header', input.headerName !== undefined);
      if (input.harnesses) refuseForHarness(input, context);
    } else {
      require('credentialVariable', input.auth === 'bearer_token', input.credentialVariable !== undefined);
    }
    if (input.scope === 'personal' && input.credentialMode === 'shared') {
      const message = 'only connectors of the organization can share a credential';
      context.addIssue({ code: 'custom', path: ['credentialMode'], message });
    }
    if (input.scope === 'personal' && input.transport === 'stdio') {
      const message = 'only connectors of the organization can run a command';
      context.addIssue({ code: 'custom', path: ['scope'], message });
    }
  });
export type CreateConnector = z.infer<typeof CreateConnector>;

/**
 * Address, command and sign-in are fixed: a change would send stored credentials elsewhere. So is `name`,
 * which the agent, turns that run and past calls know the connector by. People rename `displayName`.
 */
export const UpdateConnector = z.strictObject({
  displayName: common.displayName.optional(),
  status: ConnectorStatus.optional(),
  credentialMode: ConnectorCredentialMode.optional(),
  policy: CheckedPolicy.optional(),
});
export type UpdateConnector = z.infer<typeof UpdateConnector>;

/**
 * The caller's own credential, or the organization's when the connector shares one. Not for `oauth`,
 * where people sign in instead.
 */
export const PutConnectorCredential = z.strictObject({
  credential: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .regex(/^[\x20-\x7e]*$/, { error: 'must be one line of ASCII text' }),
});
export type PutConnectorCredential = z.infer<typeof PutConnectorCredential>;

/**
 * Sets or removes (`effect: null`) the rule for one tool. `connector` is the rule for everybody who
 * uses it; `user` is the caller's own. A personal connector has one person and one rule for each tool, the
 * connector's, whichever of the two is sent.
 */
export const PutConnectorToolRule = z
  .strictObject({
    level: z.enum(['connector', 'user']),
    /** The server's own name for the tool. */
    tool: z.string().min(1).max(200),
    effect: ToolEffect.nullable(),
    /** Users can only make the effect stricter for themselves. For `connector` only. */
    locked: z.boolean().default(false),
  })
  .refine(({ locked, effect }) => !locked || effect !== 'allow', LOCKED_OPEN)
  .refine((rule) => !rule.locked || (rule.level === 'connector' && rule.effect !== null), {
    path: ['locked'],
    error: 'only a rule of the connector can be locked',
  });
export type PutConnectorToolRule = z.infer<typeof PutConnectorToolRule>;

/** Difference between the last tool list and the one before, by the server's names. */
export const ConnectorToolChanges = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
  /** Same name, but another description, schema or annotation. */
  changed: z.array(z.string()),
});
export type ConnectorToolChanges = z.infer<typeof ConnectorToolChanges>;

export const ConnectorDiscovery = z.object({
  toolCount: z.number().int().nonnegative(),
  /** Changes whenever a name, description, schema or annotation does. Null before the first list. */
  hash: z.string().nullable(),
  /** When the server last answered. */
  refreshedAt: Timestamp.nullable(),
  /** When the list last differed from the one before. */
  changedAt: Timestamp.nullable(),
  /** What the last successful refresh changed. Null for the first one. */
  changes: ConnectorToolChanges.nullable(),
  /** Why the last attempt failed. Null when it worked. */
  problem: z.string().nullable(),
});
export type ConnectorDiscovery = z.infer<typeof ConnectorDiscovery>;

const OAuthScopes = z
  .array(z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/, { error: 'not a valid scope' }))
  .max(100);

/** How a connector with `auth: 'oauth'` is signed in to. Never holds a token or the client secret. */
export const ConnectorOAuthView = z.object({
  /** Of the sign-in that the caller's calls use: their own, or the organization's. */
  status: ConnectorSignInStatus,
  /** The authorization server. Null before the first sign-in was started. */
  issuer: z.string().nullable(),
  /** The scopes to ask for. Empty: those that the server names. */
  scopes: z.array(z.string()),
  /** Null: the platform registers itself at the first sign-in, if the server allows that. */
  client: z
    .object({
      clientId: z.string(),
      source: z.enum(['entered', 'registered']),
      hasSecret: z.boolean(),
      /** For a harness that connects: where its program waits for the browser. Null: at any free port. */
      callbackPort: CallbackPort.nullable(),
    })
    .nullable(),
});
export type ConnectorOAuthView = z.infer<typeof ConnectorOAuthView>;

/**
 * Replaces how the platform signs in, for servers that do not let it register itself. A change of the
 * client ends every sign-in made with the one before.
 */
export const PutConnectorOAuth = z.strictObject({
  /** Null goes back to registering automatically. */
  client: z
    .strictObject({
      clientId: z.string().trim().min(1).max(1_000),
      /** Leave it out for a public client, or to keep the stored one of the same client ID. */
      clientSecret: z.string().trim().min(1).max(4_000).optional(),
      /**
       * For a connector of a harness, and required if one of them waits at a port: the client is registered
       * with the redirect address `http://localhost:<port>/callback`, or the `callbackPath` of the harness.
       */
      callbackPort: CallbackPort.optional(),
    })
    .nullable(),
  scopes: OAuthScopes.default([]),
});
export type PutConnectorOAuth = z.infer<typeof PutConnectorOAuth>;

/** Open the address in the browser that asked for it, before it expires. It works once. */
export const ConnectorOAuthStart = z.object({ authorizationUrl: z.url(), expiresAt: Timestamp });
export type ConnectorOAuthStart = z.infer<typeof ConnectorOAuthStart>;

/** Why a sign-in to a connector could not start or did not end well. */
export const ConnectorSignInProblem = z.enum([
  /** The person said no at the server. */
  'access_denied',
  /** It took too long, was used before, or did not start here. */
  'expired',
  /** Another person came back than the one who started, or nobody was signed in to the product. */
  'wrong_user',
  /** The connector is gone, or its settings or the person's rights changed meanwhile. */
  'not_allowed',
  /** The connector or its server lacks something that is needed, such as PKCE. */
  'not_supported',
  /** The server registers nobody: an admin has to enter a client ID. */
  'client_required',
  /** The server does not accept the client ID or secret. */
  'client_refused',
  /** The answer came from another server than the one that was asked. */
  'issuer_mismatch',
  'refused',
  'unreachable',
  'unexpected',
]);
export type ConnectorSignInProblem = z.infer<typeof ConnectorSignInProblem>;

/**
 * The query with which the browser comes back to the page of the connector,
 * `/o/<org>/settings/connectors/<id>`, or to `/` when it is not known which connector it was.
 */
export const ConnectorSignInResult = z.object({
  signIn: z.enum(['success', 'denied', 'failed']),
  /** Missing after a success. */
  reason: ConnectorSignInProblem.optional(),
});
export type ConnectorSignInResult = z.infer<typeof ConnectorSignInResult>;

export const ConnectorView = z.object({
  id: Id,
  name: ConnectorName,
  displayName: z.string(),
  scope: ConnectorScope,
  status: ConnectorStatus,
  /** Set for a connector that comes with a plugin. A session cannot choose it by itself. */
  plugin: ConnectorPlugin.nullable(),
  transport: ConnectorTransport,
  url: z.string().nullable(),
  command: z.string().nullable(),
  args: z.array(z.string()),
  /** Names of the variables a command gets, without their values. */
  environment: z.array(z.string()),
  auth: ConnectorAuth,
  headerName: z.string().nullable(),
  credentialVariable: z.string().nullable(),
  credentialMode: ConnectorCredentialMode,
  policy: ConnectorPolicy,
  /** The one the caller's calls use. Null when there is none, or none is needed. */
  credential: CredentialView.nullable(),
  /** Whether the caller's calls would be refused for lack of a credential. */
  needsCredential: z.boolean(),
  /** Only with `auth: 'oauth'`, and not for a connector of a harness. */
  oauth: ConnectorOAuthView.optional(),
  /**
   * The harnesses whose own program connects to it, and how the caller is signed in for each. Null: the
   * gateway connects, for every harness.
   */
  harnesses: z.array(ConnectorHarnessView).nullable(),
  /** Whether the caller may change the connector, and not only use it. */
  manageable: z.boolean(),
  discovery: ConnectorDiscovery,
  createdAt: Timestamp,
});
export type ConnectorView = z.infer<typeof ConnectorView>;

/** The shared connectors and the caller's own, disabled ones included. */
export const ConnectorList = z.object({
  items: z.array(ConnectorView),
  nextCursor: z.null(),
  /** What a new connector can use on this installation. */
  offeredTransports: z.array(ConnectorTransport),
  /** The harnesses that a new connector can leave the connection to. Empty: that is turned off. */
  offeredHarnesses: z.array(HarnessKind),
});
export type ConnectorList = z.infer<typeof ConnectorList>;

export const ConnectorToolView = z.object({
  /** The server's own name. Rules use it. */
  name: z.string(),
  /** The name the agent sees, `<connector>__<tool>`, shortened with a hash when it is too long. */
  exposedName: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: z.record(z.string(), z.unknown()).nullable(),
  /** What happens when the caller's agent uses the tool, in every mode that `modes` does not except. */
  effect: ToolEffect,
  /** What it comes to in each permission mode. */
  modes: z.record(PermissionMode, ToolEffect),
  /** Which rule decided: the connector's default, its read-only setting, or a rule for the tool. */
  decidedBy: z.enum(['default', 'read_only', 'connector', 'user']),
  /** Whether the caller can only make the effect stricter. */
  locked: z.boolean(),
  rules: z.object({
    connector: z.object({ effect: ToolEffect, locked: z.boolean() }).nullable(),
    user: ToolEffect.nullable(),
  }),
});
export type ConnectorToolView = z.infer<typeof ConnectorToolView>;

export const ConnectorDetail = ConnectorView.extend({ tools: z.array(ConnectorToolView) });
export type ConnectorDetail = z.infer<typeof ConnectorDetail>;

/**
 * Replaces the connectors that were chosen for a session. Those that its plugins need have to be named too:
 * leaving one out is refused with `conflict` and a `RequiredByPlugin`. Naming one does not make it chosen.
 * Calls feel it at once, the agent's tool list next turn.
 */
export const PutSessionConnectors = z.strictObject({ connectorIds: ConnectorIds });
export type PutSessionConnectors = z.infer<typeof PutSessionConnectors>;

/** A connector of a session, as its owner's calls would find it. */
export const SessionConnectorView = z.object({
  id: Id,
  name: ConnectorName,
  displayName: z.string(),
  scope: ConnectorScope,
  status: ConnectorStatus,
  /** Set when it was made for a plugin. */
  plugin: ConnectorPlugin.nullable(),
  /**
   * The plugins of the session that need it, with their names for the server. While there is one, the
   * connector cannot be taken away.
   */
  requiredBy: z.array(ConnectorPlugin),
  /** The harnesses whose own program connects to it. Null: the gateway does. */
  harnesses: z.array(HarnessKind).nullable(),
  needsCredential: z.boolean(),
  grantedAt: Timestamp,
});
export type SessionConnectorView = z.infer<typeof SessionConnectorView>;

/** `details` of a refusal to take away, disable or deny a connector that a plugin needs. */
export const RequiredByPlugin = z.object({
  reason: z.literal('required_by_plugin'),
  connector: z.object({ id: Id, name: ConnectorName }),
  plugins: z.array(ConnectorPlugin.pick({ id: true, name: true })),
});
export type RequiredByPlugin = z.infer<typeof RequiredByPlugin>;
