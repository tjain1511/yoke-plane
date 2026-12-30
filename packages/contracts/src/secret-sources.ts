import { z } from 'zod';
import { Id, Timestamp } from './common.ts';
import { CredentialView } from './providers.ts';

/**
 * Where values come from that sessions get as environment variables. A source is set up once and read
 * again for every turn, so a machine that slept gets new values.
 */
export const SecretSourceKind = z.enum(['static', 'vault', 'aws_role']);
export type SecretSourceKind = z.infer<typeof SecretSourceKind>;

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

const VaultConfig = z.strictObject({
  kind: z.literal('vault'),
  address: z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' }).max(500),
  namespace: VaultPath.optional(),
  /** AppRole logs in for every read. A token is used as it is, and nobody renews it. */
  auth: z.enum(['token', 'approle']),
  /** Where the AppRole method is mounted. */
  authMount: VaultPath.default('approle'),
  /** `kv2` reads the newest version of a secret. `dynamic` makes new credentials for every read. */
  engine: z.enum(['kv2', 'dynamic']),
  /** Only for `kv2`: the mount of the engine. */
  mount: VaultPath.default('secret'),
  /** Below the mount for `kv2`, such as `team/app`. The whole path otherwise: `database/creds/app`. */
  path: VaultPath,
});

const SESSION_NAME_PARTS = /\{sessionId\}|\{userId\}/g;
const AwsRoleConfig = z.strictObject({
  kind: z.literal('aws_role'),
  region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, { error: 'must be a region such as eu-west-1' }),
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
});

const StaticConfig = z.strictObject({ kind: z.literal('static') });

/** What is known about a source besides its credential. */
export const SecretSourceConfig = z.discriminatedUnion('kind', [StaticConfig, VaultConfig, AwsRoleConfig]);
export type SecretSourceConfig = z.infer<typeof SecretSourceConfig>;

/** What a source needs to be read. Write-only: it is in the secret store and never sent back. */
export const SecretSourceCredential = z.union([
  z.strictObject({ value: z.string().min(1).max(64_000) }),
  z.strictObject({ token: line(4_000) }),
  z.strictObject({ roleId: line(4_000), secretId: line(4_000) }),
  z.strictObject({ accessKeyId: line(200), secretAccessKey: line(200) }),
]);
export type SecretSourceCredential = z.infer<typeof SecretSourceCredential>;

/** The credential that this configuration takes. */
export const credentialFits = (config: SecretSourceConfig, credential: SecretSourceCredential): boolean => {
  if (config.kind === 'static') return 'value' in credential;
  if (config.kind === 'aws_role') return 'accessKeyId' in credential;
  return config.auth === 'token' ? 'token' in credential : 'roleId' in credential;
};

/**
 * Replaces the configuration, of the same kind, and its credential together, so that a stored credential is never sent to
 * an address that somebody entered later.
 */
const Configuration = z.strictObject({ config: SecretSourceConfig, credential: SecretSourceCredential });
const FITS = { error: 'does not belong to this kind of source', path: ['credential'] };
const fits = (input: z.infer<typeof Configuration>) => credentialFits(input.config, input.credential);
export const PutSecretSourceConfiguration = Configuration.refine(fits, FITS);
export type PutSecretSourceConfiguration = z.infer<typeof PutSecretSourceConfiguration>;

const SourceName = line(100);
export const CreateSecretSource = Configuration.extend({
  name: SourceName,
  /** Leave it out for one that every project of the organization can use. */
  projectId: Id.optional(),
}).refine(fits, FITS);
export type CreateSecretSource = z.infer<typeof CreateSecretSource>;

export const UpdateSecretSource = z.strictObject({
  name: SourceName.optional(),
  /** Turns that need a disabled source fail before the harness starts. */
  status: z.enum(['active', 'disabled']).optional(),
});
export type UpdateSecretSource = z.infer<typeof UpdateSecretSource>;

export const SecretSourceView = z.object({
  id: Id,
  name: z.string(),
  projectId: Id.nullable(),
  status: z.enum(['active', 'disabled']),
  config: SecretSourceConfig,
  /** Grows with every new configuration. */
  version: z.number().int().positive(),
  credential: CredentialView.nullable(),
  /** The last check of the current version. `checkedAt` is null when there was none. */
  validation: z.object({ checkedAt: Timestamp.nullable(), problem: z.string().nullable() }),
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
const SourceField = line(200);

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
   * Only for `aws_role`: AWS SDKs and the AWS CLI fetch keys in the machine whenever they need them, so
   * they outlive the keys the turn began with.
   */
  z.strictObject({ type: z.literal('aws_container') }),
]);
export type SecretDelivery = z.infer<typeof SecretDelivery>;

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
/** Replaces the optional bindings that the session chose. Counts from its next turn. */
export const PutSessionSecretBindings = z.strictObject({ bindingIds: SecretBindingIds });
export type PutSessionSecretBindings = z.infer<typeof PutSessionSecretBindings>;

/** Every binding that counts for the next turn of a session, the chosen ones marked. */
export const SessionSecretBindingList = z.object({
  items: z.array(SecretBindingView.extend({ chosen: z.boolean() })),
  nextCursor: z.null(),
});
export type SessionSecretBindingList = z.infer<typeof SessionSecretBindingList>;
