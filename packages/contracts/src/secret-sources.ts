import { z } from 'zod';
import { UnavailableCode } from './availability.ts';
import { AwsAccountId, AwsSignInStatus, AwsSignInView } from './aws-sign-ins.ts';
import { Id, Timestamp } from './common.ts';
import { WireGuardConfig, WireGuardKey } from './private-networks.ts';
import { CredentialView } from './providers.ts';

/**
 * What gives sessions access to something outside: a connection, as people see it (ADR 0042). It is set up
 * once and asked again for every turn, so a machine that slept gets new values.
 */
export const SecretSourceKind = z.enum(['static', 'vault', 'aws_role', 'aws_sso', 'vpn_wireguard']);
export type SecretSourceKind = z.infer<typeof SecretSourceKind>;
/** Those that an organization can turn off. A typed-in value is none: it is only stored here. */
export const ConnectionKind = SecretSourceKind.exclude(['static']);
export type ConnectionKind = z.infer<typeof ConnectionKind>;

/** `organization`: administrators set it up for everybody. `personal`: one member's own, for their sessions. */
export const ConnectionScope = z.enum(['organization', 'personal']);
export type ConnectionScope = z.infer<typeof ConnectionScope>;
/**
 * What a member may set up alone. Those that lead to an address somebody enters are for administrators: the
 * address is reached from where this installation runs.
 */
export const PERSONAL_KINDS: readonly SecretSourceKind[] = ['static', 'aws_role', 'aws_sso'];

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]*$/u, { error: 'must be one line' });

/** A path in Vault, without the slashes around it and without a way up. */
const VaultPath = z
  .string()
  .trim()
  .max(500)
  .regex(/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[\w.@+=-]+(?:\/[\w.@+= -]+)*$/, {
    error: 'must be a path such as team/app, without a leading slash',
  });

/** Whom an identity token of this installation is meant for. The other side compares it. */
const Audience = line(200).regex(/^[\x21-\x7e]+$/, { error: 'must be one word' });

const Certificates = z
  .string()
  .trim()
  .max(20_000)
  .regex(/^(?:-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----\s*)+$/, {
    error: 'must be certificates in PEM',
  });

const VaultConfig = z
  .strictObject({
    kind: z.literal('vault'),
    address: z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' }).max(500),
    namespace: VaultPath.optional(),
    /** Certificates in PEM that its certificate is checked against, instead of the public authorities. */
    caCertificate: Certificates.optional(),
    /**
     * `jwt` signs in with an identity token of this installation, so nothing is stored. AppRole logs in for
     * every read. A token is used as it is, and nobody renews it.
     */
    auth: z.enum(['token', 'approle', 'jwt']),
    /** Where the method is mounted. For `jwt` usually `jwt`. */
    authMount: VaultPath.default('approle'),
    /** Only for `jwt`: the role to sign in to, and the audience that it expects. */
    role: line(200).optional(),
    audience: Audience.default('vault'),
    /**
     * `kv2` reads the newest version of a secret. `dynamic` makes new credentials for every read. `none`
     * reads nothing: sessions only get a token for Vault itself.
     */
    engine: z.enum(['kv2', 'dynamic', 'none']),
    /** Only for `kv2`: the mount of the engine. */
    mount: VaultPath.default('secret'),
    /** Below the mount for `kv2`, such as `team/app`. The whole path otherwise: `database/creds/app`. */
    path: VaultPath.optional(),
    /**
     * For sessions that get a token. With `auth: token` the token is always a new one below the stored one.
     * Named policies narrow it further; without them it has those of the login.
     */
    tokenPolicies: z.array(line(200)).max(20).default([]),
    tokenSeconds: z.number().int().min(60).max(43_200).default(3_600),
  })
  .refine(({ engine, path }) => engine === 'none' || path !== undefined, {
    path: ['path'],
    error: 'needed to read something',
  })
  .refine(({ auth, role }) => auth !== 'jwt' || role !== undefined, {
    path: ['role'],
    error: 'needed to sign in with an identity token',
  });

const AwsRegion = z
  .string()
  .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, { error: 'must be a region such as eu-west-1' });

const SESSION_NAME_PARTS = /\{sessionId\}|\{userId\}/g;
const isPolicy = (text: string): boolean => {
  try {
    const policy: unknown = JSON.parse(text);
    return typeof policy === 'object' && policy !== null && 'Statement' in policy;
  } catch {
    return false;
  }
};
const AwsRoleConfig = z.strictObject({
  kind: z.literal('aws_role'),
  region: AwsRegion,
  roleArn: z
    .string()
    .max(2_048)
    .regex(/^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]+$/, { error: 'must be the ARN of a role' }),
  externalId: z
    .string()
    .regex(/^[\w+=,.@:/-]{2,1224}$/, { error: 'not a valid external ID' })
    .optional(),
  /** What CloudTrail shows. `{sessionId}` and `{userId}` stand for the session and its owner. */
  sessionName: z
    .string()
    .default('yoke-{sessionId}')
    .refine((text) => /^[\w+=,.@-]{2,64}$/.test(text.replace(SESSION_NAME_PARTS, 'x'.repeat(36))), {
      error: 'letters, digits and +=,.@_- only, and at most 64 characters with the IDs filled in',
    }),
  durationSeconds: z.number().int().min(900).max(43_200).default(3_600),
  /**
   * `web_identity` shows AWS an identity token of this installation, so no key of AWS is stored.
   * `access_key` signs with the stored key of a user that may only assume the role.
   */
  auth: z.enum(['access_key', 'web_identity']).default('access_key'),
  audience: Audience.default('sts.amazonaws.com'),
  /**
   * Marks the keys with organization, user and session, for CloudTrail and for policies. The role has to
   * allow `sts:TagSession`.
   */
  sessionTags: z.boolean().default(true),
  /** Keys can do only what both the role and this policy allow. */
  sessionPolicy: z
    .string()
    .max(2_048)
    .refine(isPolicy, { error: 'must be an IAM policy in JSON' })
    .optional(),
});

/**
 * AWS IAM Identity Center: a person signs in at AWS, and sessions get keys for one permission set of theirs.
 * In AWS they are that person. The account and the permission set are chosen after the first sign-in.
 */
const AwsSsoConfig = z
  .strictObject({
    kind: z.literal('aws_sso'),
    /** The AWS access portal. AWS gets it with the sign-in; nothing is requested from it here. */
    startUrl: z
      .url({ protocol: /^https$/, error: 'must be an https URL such as https://example.awsapps.com/start' })
      .max(500),
    /** Where the Identity Center is, which is often not where programs work. */
    ssoRegion: AwsRegion,
    region: AwsRegion,
    accountId: AwsAccountId.optional(),
    accountName: line(200).optional(),
    roleName: z
      .string()
      .regex(/^[\w+=,.@-]{1,64}$/, { error: 'must be the name of a permission set' })
      .optional(),
  })
  .refine(({ accountId, roleName }) => (accountId === undefined) === (roleName === undefined), {
    path: ['roleName'],
    error: 'choose the account and the permission set together',
  });

const StaticConfig = z.strictObject({ kind: z.literal('static') });

/** What is known about a source besides its credential. */
export const SecretSourceConfig = z.discriminatedUnion('kind', [
  StaticConfig,
  VaultConfig,
  AwsRoleConfig,
  AwsSsoConfig,
  WireGuardConfig,
]);
export type SecretSourceConfig = z.infer<typeof SecretSourceConfig>;

/** What a source needs to be read. Write-only: it is in the secret store and never sent back. */
export const SecretSourceCredential = z.union([
  z.strictObject({ value: z.string().min(1).max(64_000) }),
  z.strictObject({ token: line(4_000) }),
  z.strictObject({ roleId: line(4_000), secretId: line(4_000) }),
  z.strictObject({ accessKeyId: line(200), secretAccessKey: line(200) }),
  z.strictObject({ presharedKey: WireGuardKey }),
]);
export type SecretSourceCredential = z.infer<typeof SecretSourceCredential>;

/** Whether it signs in with an identity token of this installation instead of a stored credential. */
export const usesIdentity = (config: SecretSourceConfig): boolean =>
  (config.kind === 'aws_role' && config.auth === 'web_identity') ||
  (config.kind === 'vault' && config.auth === 'jwt');

/** Whether this is the credential that the configuration takes, or none where it takes none. */
export const credentialFits = (
  config: SecretSourceConfig,
  credential: SecretSourceCredential | undefined,
): boolean => {
  // Of an Identity Center, a person signs in instead.
  if (usesIdentity(config) || config.kind === 'aws_sso') return credential === undefined;
  // The keys of machines are made here. A server may ask for one more, which it shares with all of them.
  if (config.kind === 'vpn_wireguard') return credential === undefined || 'presharedKey' in credential;
  if (credential === undefined) return false;
  if (config.kind === 'static') return 'value' in credential;
  if (config.kind === 'aws_role') return 'accessKeyId' in credential;
  return config.auth === 'token' ? 'token' in credential : 'roleId' in credential;
};

/**
 * Replaces the configuration, of the same kind, and its credential together, so that a stored credential is never sent to
 * an address that somebody entered later.
 */
const Configuration = z.strictObject({
  config: SecretSourceConfig,
  /** Left out when the source signs in with an identity token. */
  credential: SecretSourceCredential.optional(),
});
const FITS = { error: 'does not belong to this kind of source', path: ['credential'] };
const fits = (input: z.infer<typeof Configuration>) => credentialFits(input.config, input.credential);
export const PutSecretSourceConfiguration = Configuration.refine(fits, FITS);
export type PutSecretSourceConfiguration = z.infer<typeof PutSecretSourceConfiguration>;

const SourceName = line(100);
/**
 * Whether sessions need it. A turn starts without a connection that does not work, and says so, unless it
 * is one that they need. The setting `connections.whenUnavailable` can decide for all of them.
 */
const Required = z.boolean();
export const CreateSecretSource = Configuration.extend({
  name: SourceName,
  scope: ConnectionScope.default('organization'),
  /** Leave it out for one that every project of the organization can use, and for a personal one. */
  projectId: Id.optional(),
  required: Required.default(false),
})
  .refine(fits, FITS)
  .refine(({ scope, projectId }) => scope !== 'personal' || projectId === undefined, {
    path: ['projectId'],
    error: 'a personal connection belongs to no project',
  })
  .refine(({ scope, config }) => scope !== 'personal' || PERSONAL_KINDS.includes(config.kind), {
    path: ['config', 'kind'],
    error: 'only administrators can add a connection of this kind',
  });
export type CreateSecretSource = z.infer<typeof CreateSecretSource>;

export const UpdateSecretSource = z.strictObject({
  name: SourceName.optional(),
  /** Turns start without a disabled source, or not at all when sessions need it. */
  status: z.enum(['active', 'disabled']).optional(),
  required: Required.optional(),
});
export type UpdateSecretSource = z.infer<typeof UpdateSecretSource>;

/** What the other side has to trust, so that this source can sign in there without a stored credential. */
export const SourceIdentity = z.object({
  issuer: z.string(),
  /** Belongs to this source of this organization alone. A rule that does not compare it trusts everybody here. */
  subject: z.string(),
  audience: z.string(),
  /** False when the other side cannot reach the issuer, which must have a public https address. */
  reachable: z.boolean(),
});
export type SourceIdentity = z.infer<typeof SourceIdentity>;

export const SecretSourceView = z.object({
  id: Id,
  name: z.string(),
  /** `personal` only ever for the one who asks: nobody is shown somebody else's. */
  scope: ConnectionScope,
  projectId: Id.nullable(),
  status: z.enum(['active', 'disabled']),
  required: Required,
  config: SecretSourceConfig,
  /** Grows with every new configuration. */
  version: z.number().int().positive(),
  credential: CredentialView.nullable(),
  /** Null when it signs in with a stored credential. */
  identity: SourceIdentity.nullable(),
  /** Only of `aws_sso`, once somebody has begun to sign in. */
  signIn: AwsSignInView.nullable(),
  /** The last time that a turn read it. */
  lastUsedAt: Timestamp.nullable(),
  /** The last check of the current version. `checkedAt` is null when there was none. */
  validation: z.object({ checkedAt: Timestamp.nullable(), problem: z.string().nullable() }),
  /** Since when turns do not get it, and why. Null when the last one did. */
  failure: z
    .object({
      since: Timestamp,
      code: UnavailableCode,
      /** Without a full stop. */
      problem: z.string(),
      /** How many open sessions go on without it. */
      sessions: z.number().int().nonnegative(),
    })
    .nullable(),
  bindings: z.number().int().nonnegative(),
  createdAt: Timestamp,
});
export type SecretSourceView = z.infer<typeof SecretSourceView>;
export const SecretSourceList = z.object({ items: z.array(SecretSourceView), nextCursor: z.null() });
export type SecretSourceList = z.infer<typeof SecretSourceList>;

/**
 * Those that the platform sets itself, that change how programs start, or that sign a harness in or
 * say where it sends the login: a source must not lead somebody's subscription elsewhere.
 */
const RESERVED =
  /^(?:PATH|HOME|SHELL|USER|TMPDIR|IFS|ENV|BASH_ENV|NODE_(?:OPTIONS|PATH|EXTRA_CA_CERTS|TLS_REJECT_UNAUTHORIZED)|FAKE_API_KEY|(?:LD|DYLD|YOKE|AWS_CONTAINER|SSL_CERT|ANTHROPIC|CLAUDE|CODEX|OPENAI|GEMINI|GOOGLE_GEMINI|ANTIGRAVITY)_.*|.*_PROXY)$/;
export const SessionVariable = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, { error: 'must be the name of an environment variable' })
  .refine((name) => !RESERVED.test(name.toUpperCase()), {
    error: 'the platform or the harness uses this variable itself',
  });

/** The fields of a source: `value` of a static one, else what the source answers. */
const SourceField = line(200).refine((field) => !field.startsWith('@'), { error: 'must not begin with @' });

export const SecretDelivery = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('environment'),
    /** The field of the source for each variable, such as `{ "DB_PASSWORD": "password" }`. */
    variables: z
      .record(SessionVariable, SourceField)
      .refine((variables) => Object.keys(variables).length >= 1 && Object.keys(variables).length <= 50, {
        error: 'name between 1 and 50 variables',
      }),
  }),
  /**
   * Only for `aws_role` and `aws_sso`: AWS SDKs and the AWS CLI fetch keys in the machine whenever they need them, so
   * they outlive the keys the turn began with.
   */
  z.strictObject({ type: z.literal('aws_container') }),
  /**
   * Only for `vault`: a short-lived token of Vault for programs that speak to it themselves, as
   * `VAULT_ADDR`, `VAULT_TOKEN`, `VAULT_NAMESPACE` and `VAULT_CACERT_BYTES`. It is revoked when the turn ends.
   */
  z.strictObject({ type: z.literal('vault_token') }),
  /**
   * Only for a private network: the machine joins it when it starts or wakes, and leaves when it sleeps.
   * Turns do not start without a `required` one, as if sessions needed the connection itself.
   */
  z.strictObject({ type: z.literal('private_network'), required: z.boolean().default(false) }),
]);
export type SecretDelivery = z.infer<typeof SecretDelivery>;

/** The fields of every Vault source that are not in what it reads. */
export const VAULT_FIELDS = {
  address: '@address',
  token: '@token',
  namespace: '@namespace',
  ca: '@ca',
} as const;
const VAULT_VARIABLES = {
  VAULT_ADDR: VAULT_FIELDS.address,
  VAULT_TOKEN: VAULT_FIELDS.token,
  VAULT_NAMESPACE: VAULT_FIELDS.namespace,
  VAULT_CACERT_BYTES: VAULT_FIELDS.ca,
};
/** The field for each variable that a delivery sets. */
export const deliveredVariables = (delivery: SecretDelivery): Record<string, string> =>
  delivery.type === 'environment'
    ? delivery.variables
    : delivery.type === 'vault_token'
      ? VAULT_VARIABLES
      : {};

/** Where the values of a session are on its machine: only in its turns, or everywhere on it. */
export const SecretAvailability = z.enum(['turn', 'machine']);
export type SecretAvailability = z.infer<typeof SecretAvailability>;

/** `always` counts for every session of the scope. `optional` only where a session chooses it. */
export const SecretBindingMode = z.enum(['always', 'optional']);
export type SecretBindingMode = z.infer<typeof SecretBindingMode>;

export const CreateSecretBinding = z.strictObject({
  sourceId: Id,
  /** Leave it out for every project of the organization. */
  projectId: Id.optional(),
  mode: SecretBindingMode,
  delivery: SecretDelivery,
});
export type CreateSecretBinding = z.infer<typeof CreateSecretBinding>;

/** What members see: which variables there are and where they come from, never a value. */
export const SecretBindingView = z.object({
  id: Id,
  source: z.object({
    id: Id,
    name: z.string(),
    kind: SecretSourceKind,
    status: z.enum(['active', 'disabled']),
    scope: ConnectionScope,
    required: Required,
    /** Why turns do not get it now, as far as is known. */
    problem: z.object({ code: UnavailableCode, reason: z.string(), since: Timestamp }).nullable(),
    /** Only of `aws_sso`, once somebody has signed in. `own`: the one who asks may sign in again. */
    signIn: z.object({ status: AwsSignInStatus, endsAt: Timestamp.nullable(), own: z.boolean() }).nullable(),
  }),
  projectId: Id.nullable(),
  mode: SecretBindingMode,
  delivery: SecretDelivery,
  createdAt: Timestamp,
});
export type SecretBindingView = z.infer<typeof SecretBindingView>;
export const SecretBindingList = z.object({ items: z.array(SecretBindingView), nextCursor: z.null() });
export type SecretBindingList = z.infer<typeof SecretBindingList>;
/** With `projectId`: those that count for sessions of this project. */
export const SecretBindingQuery = z.object({ projectId: Id.optional() });

export const SecretBindingIds = z
  .array(Id)
  .max(50)
  .refine((ids) => new Set(ids).size === ids.length, { error: 'names a binding twice' });
/**
 * Replaces the optional bindings that the session chose. Counts from its next turn, and within seconds for the
 * rest of a machine that runs.
 */
export const PutSessionSecretBindings = z.strictObject({
  bindingIds: SecretBindingIds,
  /** Those with the mode `always` that the session goes without. Missing: as before. */
  leftOutBindingIds: SecretBindingIds.optional(),
  /** Whether the machine gets the token of the GitHub connection. Missing: as before. */
  githubToken: z.boolean().optional(),
});
export type PutSessionSecretBindings = z.infer<typeof PutSessionSecretBindings>;

/** The variables with the token of a GitHub connection. */
export const GITHUB_TOKEN_VARIABLES = ['GITHUB_TOKEN', 'GH_TOKEN'] as const;

/**
 * The token of the owner's GitHub connection in a session.
 * `given`: the session has it. `off`: the session goes without. `setting`: the setting `git.machineToken` says
 * no. `limited`: the rules about repositories are narrower than the token. `own_variable`: a binding of the
 * session sets one of the variables, and wins. `no_account`: the owner has connected none that works.
 */
export const GithubTokenState = z.enum(['given', 'off', 'setting', 'limited', 'own_variable', 'no_account']);
export type GithubTokenState = z.infer<typeof GithubTokenState>;
export const SessionGithubToken = z.object({
  state: GithubTokenState,
  /** The login at the host. Null when there is no connection. */
  account: z.string().nullable(),
  /** How it was connected: with the App, or as a token that the person pasted. */
  auth: z.enum(['app', 'token']).nullable(),
});
export type SessionGithubToken = z.infer<typeof SessionGithubToken>;

/** Every binding that counts for a session now, the chosen ones marked. */
export const SessionSecretBindingList = z.object({
  items: z.array(SecretBindingView.extend({ chosen: z.boolean() })),
  /** Those that would count, had the session not left them out. */
  leftOut: z.array(SecretBindingView).default([]),
  /** Where the values are: in turns only, or on the whole machine. */
  availability: SecretAvailability.default('turn'),
  /** The machine that runs is too old to take them outside of turns. The next one does. */
  outdatedMachine: z.boolean().default(false),
  githubToken: SessionGithubToken.default({ state: 'no_account', account: null, auth: null }),
  nextCursor: z.null(),
});
export type SessionSecretBindingList = z.infer<typeof SessionSecretBindingList>;
