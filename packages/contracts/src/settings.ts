import { z } from 'zod';
import { PortRange } from './access.ts';
import { MAX_IMAGE_BYTES, MAX_IMAGES_PER_MESSAGE } from './attachments.ts';
import { GitHostKind, GitOwner, GitRef, RepositoryAccess } from './git.ts';
import { HarnessKind, Id, PageQuery, Timestamp, ToolEffect, UserRef } from './common.ts';
import { RepositoryServers } from './machine-servers.ts';
import { ModelId, ReasoningEffort } from './models.ts';
import { PermissionMode } from './modes.ts';
import { MAX_PLUGIN_BYTES, PluginSourceKind } from './plugins.ts';
import { MAX_SKILL_BYTES, SkillSourceKind } from './skills.ts';
import { ConnectionKind, SecretAvailability } from './secret-sources.ts';
import { PreviewNetwork } from './preview-network.ts';
import { MAX_ARTIFACT_BYTES, MAX_DOWNLOAD_BYTES, MAX_VIEW_BYTES } from './workspace.ts';

/** Where a value can be set, broadest first. The most specific one that is allowed to wins. */
export const SettingScope = z.enum(['platform', 'organization', 'project', 'user', 'session']);
export type SettingScope = z.infer<typeof SettingScope>;

const seconds = (max: number) => z.number().int().min(1).max(max);
const DAY = 86_400;
const unique = (values: readonly string[]) => new Set(values).size === values.length;
const TWICE = { error: 'must not name anything twice' };
/**
 * A model, or with `*` at its end every model that starts so. The most exact one counts, and upper and
 * lower case are the same.
 */
export const ModelPattern = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}\*?$/, {
  error: 'must be the name of a model, with * at the end for all that start so',
});
const PriceMicros = z.number().int().min(0).max(1_000_000_000_000);
/** Millionths of a US dollar for a million tokens. */
export const ModelPrice = z.strictObject({
  input: PriceMicros,
  /** Null: like `input`. */
  cacheRead: PriceMicros.nullable(),
  /** Null: like `input`. */
  cacheWrite: PriceMicros.nullable(),
  output: PriceMicros,
});
export type ModelPrice = z.infer<typeof ModelPrice>;
/** Millionths of a US dollar in a month. Null: no limit. */
const MonthlyCost = z.number().int().min(0).max(1_000_000_000_000).nullable();
const Models = z.array(ModelId).max(100).refine(unique, TWICE);

/**
 * A name for branches. `{id}` stands for a short id of the session, which keeps names apart, and `{title}`
 * for its title in small letters.
 */
export const BranchPattern = z
  .string()
  .max(100)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_./{}-]*$/, { error: 'use letters, digits and any of _ . / -' })
  .refine((pattern) => pattern.includes('{id}'), { error: 'must have {id} in it' })
  .refine((pattern) => !/[{}]/.test(pattern.replaceAll(/\{(?:id|title)\}/g, '')), {
    error: 'knows only {id} and {title}',
  })
  .refine((pattern) => GitRef.safeParse(pattern.replaceAll(/\{(?:id|title)\}/g, 'x')).success, {
    error: 'does not make a name that git accepts',
  });
/** What git writes into a commit, without what would break its lines. */
const CommitName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^<>\p{Cc}]+$/u, { error: 'must be a name without < and >' });
const CommitEmail = z.email().max(200);

/** What happens to a turn whose connection does not work. `as_set`: each connection decides. */
export const WhenUnavailable = z.enum(['as_set', 'continue', 'refuse']);
export type WhenUnavailable = z.infer<typeof WhenUnavailable>;

/**
 * What people may do with the desktop of their machine. `drive`: use it. `watch_first`: the same, but it
 * opens as something to watch, so that nobody disturbs the agent by accident. `watch_only`: nobody uses it.
 */
export const DesktopControl = z.enum(['drive', 'watch_first', 'watch_only']);
export type DesktopControl = z.infer<typeof DesktopControl>;

/**
 * The value of every setting. History and previews show values to everybody who may read settings, so
 * a value is a number, a switch, a fixed word, an id or a text of a form that is checked, never free text:
 * a secret has no place here. The name of a model is an id too, although nobody can check that it exists.
 * The name in commits is the one exception, because every commit shows it anyway.
 * A changed schema needs a migration of the stored values and a new `schemaVersion` in the registry.
 */
export const SETTING_VALUES = {
  'session.idleTimeoutSeconds': seconds(7 * DAY),
  'session.maxLifetimeSeconds': seconds(30 * DAY),
  'session.approvalTimeoutSeconds': seconds(7 * DAY),
  'session.permissionMode': PermissionMode,
  'harness.enabled': z.array(HarnessKind).max(HarnessKind.options.length).refine(unique, TWICE),
  'harness.allowStoredSubscriptions': z.boolean(),
  'model.fake.default': ModelId.nullable(),
  'model.fake.effort': ReasoningEffort.nullable(),
  'model.fake.allowed': Models,
  'model.claude-code.default': ModelId.nullable(),
  'model.claude-code.effort': ReasoningEffort.nullable(),
  'model.claude-code.allowed': Models,
  'model.codex.default': ModelId.nullable(),
  'model.codex.effort': ReasoningEffort.nullable(),
  'model.codex.allowed': Models,
  'model.antigravity.default': ModelId.nullable(),
  'model.antigravity.effort': ReasoningEffort.nullable(),
  'model.antigravity.allowed': Models,
  'model.allowCustom': z.boolean(),
  'provider.allowedProfileIds': z.array(Id).max(100).refine(unique, TWICE),
  /** Null: a session without a profile gets the only one that fits. */
  'provider.defaultProfileId': Id.nullable(),
  'connector.defaultEffect': ToolEffect,
  'connector.allowPersonal': z.boolean(),
  'connector.allowHarness': z.boolean(),
  'skill.allowPersonal': z.boolean(),
  'skill.allowedSources': z.array(SkillSourceKind).max(SkillSourceKind.options.length).refine(unique, TWICE),
  'skill.maxBytes': z.number().int().min(1024).max(MAX_SKILL_BYTES),
  'plugin.enabled': z.boolean(),
  'plugin.allowPersonal': z.boolean(),
  'plugin.allowHooks': z.boolean(),
  'plugin.allowServers': z.boolean(),
  'plugin.allowedSources': z
    .array(PluginSourceKind)
    .max(PluginSourceKind.options.length)
    .refine(unique, TWICE),
  /** Owners of repositories, such as `acme` or `gitlab.example.test/group`. Empty: all. */
  'plugin.allowedOwners': z.array(GitOwner).max(100).refine(unique, TWICE),
  'plugin.maxBytes': z.number().int().min(1024).max(MAX_PLUGIN_BYTES),
  'harness.machineServers': z.boolean(),
  'harness.repositoryServers': RepositoryServers,
  'tools.builtinEffect': ToolEffect,
  'quota.maxConcurrentSessionsPerUser': z.number().int().min(0).max(100_000).nullable(),
  'quota.maxConcurrentSessionsPerOrganization': z.number().int().min(0).max(100_000).nullable(),
  'budget.monthlyMachineHours': z.number().min(0).max(10_000_000).nullable(),
  'budget.monthlyCostMicros': MonthlyCost,
  'budget.monthlyCostMicrosPerProject': MonthlyCost,
  'budget.monthlyCostMicrosPerUser': MonthlyCost,
  'api.tokensEnabled': z.boolean(),
  'api.maxTokenLifetimeDays': z.number().int().min(1).max(3650),
  'invitation.lifetimeDays': z.number().int().min(1).max(90),
  'access.terminalEnabled': z.boolean(),
  'access.portForwardingEnabled': z.boolean(),
  'access.allowedPorts': z.array(PortRange).max(50).refine(unique, TWICE),
  'access.publicPortsEnabled': z.boolean(),
  'access.sshEnabled': z.boolean(),
  'access.sshNamesEnabled': z.boolean(),
  'access.maxGrantSeconds': seconds(DAY),
  'access.adminsMayOpen': z.boolean(),
  'access.terminalInputIsActivity': z.boolean(),
  'access.desktopEnabled': z.boolean(),
  'access.desktopControl': DesktopControl,
  'access.desktopClipboard': z.boolean(),
  'access.agentBrowser': z.boolean(),
  'access.desktopWatching': z.boolean(),
  'access.desktopIdleSeconds': z.number().int().min(60).max(DAY),
  'access.desktopIsActivity': z.boolean(),
  'git.enabledHosts': z.array(GitHostKind).max(GitHostKind.options.length).refine(unique, TWICE),
  'git.allowPersonalTokens': z.boolean(),
  'git.allowPublicUrls': z.boolean(),
  'git.allowedOwners': z.array(GitOwner).max(100).refine(unique, TWICE),
  'git.repositoryAccess': RepositoryAccess,
  'git.machineToken': z.boolean(),
  'git.branchPerSession': z.boolean(),
  'git.branchPattern': BranchPattern,
  'git.commitName': CommitName.nullable(),
  'git.commitEmail': CommitEmail.nullable(),
  'git.draftPullRequests': z.boolean(),
  'connections.allowPersonal': z.boolean(),
  'connections.enabledKinds': z
    .array(ConnectionKind)
    .max(ConnectionKind.options.length)
    .refine(unique, TWICE),
  'connections.whenUnavailable': WhenUnavailable,
  'secrets.availability': SecretAvailability,
  'connections.maxCredentialSeconds': z.number().int().min(900).max(43_200),
  'chat.images.enabled': z.boolean(),
  'chat.images.maxBytes': z.number().int().min(1024).max(MAX_IMAGE_BYTES),
  'chat.images.maxPerMessage': z.number().int().min(1).max(MAX_IMAGES_PER_MESSAGE),
  'workspace.filesEnabled': z.boolean(),
  'workspace.maxViewBytes': z.number().int().min(1024).max(MAX_VIEW_BYTES),
  'workspace.maxDownloadBytes': z.number().int().min(1024).max(MAX_DOWNLOAD_BYTES),
  'workspace.previewNetwork': PreviewNetwork,
  'workspace.artifactsEnabled': z.boolean(),
  'workspace.maxArtifactBytes': z.number().int().min(1024).max(MAX_ARTIFACT_BYTES),
  'workspace.maxArtifactBytesPerSession': z.number().int().min(1024).max(MAX_DOWNLOAD_BYTES),
  'restore.budgetChars': z.number().int().min(1_000).max(1_000_000),
  'restore.summaryChars': z.number().int().min(0).max(100_000),
  /** Millionths of a currency unit for an hour of a running machine, by provider profile. */
  'usage.hourlyRateMicros': z
    .record(Id, z.number().int().min(0).max(1_000_000_000_000))
    .refine((rates) => Object.keys(rates).length <= 100, { error: 'at most 100 profiles' }),
  'usage.liveLimits': z.boolean(),
  'usage.modelPrices': z
    .record(ModelPattern, ModelPrice)
    .refine((prices) => Object.keys(prices).length <= 200, { error: 'at most 200 models' })
    .refine((prices) => unique(Object.keys(prices).map((name) => name.toLowerCase())), TWICE),
} as const;
export type SettingValues = {
  [Key in keyof typeof SETTING_VALUES]: z.infer<(typeof SETTING_VALUES)[Key]>;
};
export type SettingKey = keyof SettingValues;
export const SettingKey = z.enum(Object.keys(SETTING_VALUES) as [SettingKey, ...SettingKey[]]);

/** The bound for scopes below: the highest number, the choices or list members left, or no `true`. */
export const SettingCap = z.union([z.number(), z.array(z.string()).max(100), z.literal(false)]);
export type SettingCap = z.infer<typeof SettingCap>;

/** What one scope says about one setting. Without `value` it only limits the scopes below. */
export const SettingEntry = z.object({
  value: z.unknown().optional(),
  locked: z.boolean(),
  cap: SettingCap.optional(),
});
export type SettingEntry = z.infer<typeof SettingEntry>;

export const ResolvedSetting = z.object({
  value: z.unknown(),
  /** The scope that decided the value. For a value that was cut down, the scope of the cap. */
  source: SettingScope,
  /** True when a more specific scope asked for more than `cap`. */
  capped: z.boolean(),
  lockedBy: SettingScope.optional(),
  cap: SettingCap.optional(),
  cappedBy: SettingScope.optional(),
});
export type ResolvedSetting = z.infer<typeof ResolvedSetting>;

/**
 * When a change is felt. `new_sessions`: a session keeps the value it was created with.
 * `new_sessions_and_turns`: also checked before every new turn; a running one finishes.
 * `new_sessions_and_machines`: also checked before a session gets another machine.
 * `next_action`: checked whenever something would use it.
 */
export const SettingTiming = z.enum([
  'new_sessions',
  'new_sessions_and_turns',
  'new_sessions_and_machines',
  'next_action',
]);
export type SettingTiming = z.infer<typeof SettingTiming>;

/** What a settings screen needs to know about a setting to show and edit it. */
export const SettingDescriptor = z.object({
  key: SettingKey,
  title: z.string(),
  description: z.string(),
  schemaVersion: z.number().int().positive(),
  type: z.enum(['number', 'boolean', 'choice', 'list', 'rates', 'prices', 'model', 'text']),
  unit: z
    .enum([
      'seconds',
      'hours',
      'days',
      'sessions',
      'micros',
      'micros_per_hour',
      'ports',
      'characters',
      'models',
      'micros_per_million_tokens',
      'git_owners',
      'bytes',
      'images',
    ])
    .nullable(),
  /** The harness whose models it is about. */
  harness: HarnessKind.nullable(),
  /** True when `null` is a value. For a number it means "no limit", for a choice "nothing chosen". */
  nullable: z.boolean(),
  minimum: z.number().nullable(),
  maximum: z.number().nullable(),
  /** The words to choose from. Null for a list of ids, or of what `unit` names. */
  options: z.array(z.string()).nullable(),
  default: z.unknown(),
  scopes: z.array(SettingScope),
  lockable: z.boolean(),
  /** `max`: `cap` is a number. `choices`: a list of `options`. Null: it takes no cap. */
  capKind: z.enum(['max', 'choices']).nullable(),
  /** Each scope can only take away from what the scope above allows. No cap is needed for that. */
  narrows: z.boolean(),
  timing: SettingTiming,
});
export type SettingDescriptor = z.infer<typeof SettingDescriptor>;

export const SettingView = SettingDescriptor.extend({
  /** What applies here, everything considered. */
  effective: ResolvedSetting,
  /** What would apply without this scope. Its lock and cap are the ones an editor must respect. */
  inherited: ResolvedSetting,
  /** What this scope itself says. Null when it says nothing. */
  own: SettingEntry.nullable(),
  /** Whether the caller may change it at this scope now. */
  editable: z.boolean(),
});
export type SettingView = z.infer<typeof SettingView>;

export const SettingsView = z.object({
  scope: SettingScope,
  /** Null for the platform. */
  scopeId: Id.nullable(),
  settings: z.array(SettingView),
});
export type SettingsView = z.infer<typeof SettingsView>;

/**
 * The most specific one given decides the scope of the view. A session's values are the ones it was
 * created with.
 */
export const SettingsQuery = z.strictObject({
  projectId: Id.optional(),
  userId: z.literal('me').optional(),
  sessionId: Id.optional(),
});
export type SettingsQuery = z.infer<typeof SettingsQuery>;

/** What is left out stays as it is. */
export const SettingChange = z
  .strictObject({
    key: SettingKey,
    value: z.unknown().optional(),
    /** Removes the value of this scope, so that it inherits again. */
    clear: z.literal(true).optional(),
    locked: z.boolean().optional(),
    /** Null removes the cap. */
    cap: SettingCap.nullable().optional(),
  })
  .refine(({ value, clear }) => value === undefined || clear === undefined, {
    path: ['clear'],
    error: 'cannot be used with `value`',
  })
  .refine(({ value, clear, locked, cap }) => [value, clear, locked, cap].some((part) => part !== undefined), {
    error: 'must change something',
  });
export type SettingChange = z.infer<typeof SettingChange>;

const Changes = z
  .array(SettingChange)
  .min(1)
  .max(50)
  .refine((changes) => unique(changes.map(({ key }) => key)), { error: 'must not name a setting twice' });

/** Scopes that can be edited in an organization. A session's own values are set when it is created. */
export const EditableSettingScope = z.enum(['organization', 'project', 'user']);
export type EditableSettingScope = z.infer<typeof EditableSettingScope>;

/** All changes are applied, or none. `scopeId`: needed for a project; for `user` always the caller. */
export const UpdateSettings = z
  .strictObject({ scope: EditableSettingScope, scopeId: Id.optional(), changes: Changes })
  .refine(({ scope, scopeId }) => scope !== 'project' || scopeId !== undefined, {
    path: ['scopeId'],
    error: 'required for a project',
  });
export type UpdateSettings = z.infer<typeof UpdateSettings>;
export const UpdatePlatformSettings = z.strictObject({ changes: Changes });
export type UpdatePlatformSettings = z.infer<typeof UpdatePlatformSettings>;

export const SettingRejection = z.object({
  key: SettingKey,
  reason: z.enum(['scope_not_allowed', 'invalid_value', 'not_lockable', 'no_cap', 'locked', 'over_cap']),
  message: z.string(),
  /** The scope whose lock or cap is in the way. */
  causedBy: SettingScope.optional(),
  cap: SettingCap.optional(),
});
export type SettingRejection = z.infer<typeof SettingRejection>;

export const SettingsPreview = z.object({
  valid: z.boolean(),
  rejections: z.array(SettingRejection),
  /** Settings that would resolve differently at this scope, or whose lock or cap would change. */
  changes: z.array(z.object({ key: SettingKey, before: ResolvedSetting, after: ResolvedSetting })),
  /**
   * How many scopes below hold a value that the new locks and caps would override or cut down.
   * Open sessions keep the values they were created with; they are counted so that somebody can end them.
   * One item for each setting whose entry would change, also with zeros. None: nothing would be saved.
   */
  affected: z.array(
    z.object({
      key: SettingKey,
      /** Only counted for a change of the platform. */
      organizations: z.number().int().min(0),
      projects: z.number().int().min(0),
      users: z.number().int().min(0),
      openSessions: z.number().int().min(0),
    }),
  ),
});
export type SettingsPreview = z.infer<typeof SettingsPreview>;

/** One change of one scope. Its settings changed together. */
export const SettingsHistoryEntry = z.object({
  id: Id,
  at: Timestamp,
  actorUserId: Id,
  /** Null when they are not a member of the organization, for example a platform administrator. */
  actor: UserRef.nullable(),
  scope: SettingScope,
  scopeId: Id.nullable(),
  /** The entry that a rollback went back to. */
  rollbackTo: Id.nullable(),
  changes: z.array(
    z.object({ key: SettingKey, before: SettingEntry.nullable(), after: SettingEntry.nullable() }),
  ),
});
export type SettingsHistoryEntry = z.infer<typeof SettingsHistoryEntry>;

/** Newest first. Without a scope: all of them. Only admins see what others changed for themselves. */
export const SettingsHistoryQuery = PageQuery.extend({
  scope: EditableSettingScope.optional(),
  scopeId: Id.optional(),
});
export type SettingsHistoryQuery = z.infer<typeof SettingsHistoryQuery>;

/**
 * Puts the scope of a history entry back to how it was right after that entry, or right before it.
 * Other scopes stay as they are.
 */
export const RollbackSettings = z.strictObject({
  entryId: Id,
  to: z.enum(['after', 'before']).default('after'),
});
export type RollbackSettings = z.infer<typeof RollbackSettings>;
