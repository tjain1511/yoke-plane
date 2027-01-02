import { z } from 'zod';
import { Id, Timestamp, UserRef } from './common.ts';
import {
  SkillGitOrigin,
  SkillGitSource,
  SkillName,
  SkillScope,
  SkillSourceKind,
  SkillStatus,
} from './skills.ts';

/**
 * Plugins (ADR 0047): a folder that somebody else wrote, with skills, commands, subagents, hooks and MCP
 * servers. The control plane reads it once and keeps it in one form of its own, a `PluginPackage`, from which
 * each harness gets what it can take. Hooks and servers run commands on the machine of a session, and nowhere
 * else.
 */

/** What no setting can exceed: all files of one plugin together. The table knows it too. */
export const MAX_PLUGIN_BYTES = 16 * 1024 * 1024;
export const MAX_PLUGIN_FILES = 2_000;
export const MAX_SESSION_PLUGINS = 20;
/** Of one kind in one plugin: skills, commands, subagents, hooks or servers. */
export const MAX_PLUGIN_PARTS = 200;
/** The text of one skill, command or subagent, in characters. */
export const MAX_PLUGIN_TEXT = 200_000;

/** The same form as the name of a skill. In front of the names of its parts: `plugin:part`. */
export const PluginName = SkillName;
/** The name of a part, as its plugin has it: also with capitals, dots and folders (`git:commit`). */
export const PluginPartName = z.string().regex(/^[A-Za-z0-9_](?:[A-Za-z0-9_.:-]{0,62}[A-Za-z0-9_])?$/);

/** From the root of the plugin. Scripts look for each other, so names stay as they are. */
export const PluginFilePath = z
  .string()
  .min(1)
  .max(400)
  .refine((path) => path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'), {
    error: 'must be a path inside the plugin',
  })
  .refine((path) => !/[\p{Cc}\\]/u.test(path), { error: 'has a character that no file can have' });

const description = z.string().max(2_000);
const text = z.string().max(MAX_PLUGIN_TEXT);

export const PluginSkill = z.object({
  name: PluginPartName,
  description,
  instructions: text,
  /** Its folder. The files in there belong to it. Empty: the root. */
  directory: z.string().max(400),
});
export type PluginSkill = z.infer<typeof PluginSkill>;

export const PluginCommand = z.object({
  name: PluginPartName,
  description,
  /** What to write after its name, such as `[file] [reason]`. */
  argumentHint: z.string().max(200),
  instructions: text,
});
export type PluginCommand = z.infer<typeof PluginCommand>;

export const PluginAgent = z.object({
  name: PluginPartName,
  description,
  instructions: text,
  /** Names of tools as Claude Code has them. Null: all of them. */
  tools: z.array(z.string().max(200)).max(200).nullable(),
  disallowedTools: z.array(z.string().max(200)).max(200),
  /** An alias or the name of a model, for the harness that knows it. */
  model: z.string().max(200).nullable(),
});
export type PluginAgent = z.infer<typeof PluginAgent>;

/** Named as Claude Code and Codex name them. `notes` of a plugin say which others it has. */
export const PluginHookEvent = z.enum([
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PreCompact',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'Stop',
]);
export type PluginHookEvent = z.infer<typeof PluginHookEvent>;

export const PluginHook = z.object({
  event: PluginHookEvent,
  /** For which tools, or for which way of starting. Empty: for all. */
  matcher: z.string().max(1_000),
  command: z.string().min(1).max(10_000),
  /** Set: `command` is a program, and no shell reads any of it. */
  args: z.array(z.string().max(10_000)).max(100).nullable(),
  /** Nobody waits for it, and what it answers has no effect. */
  async: z.boolean(),
  timeoutSeconds: z.number().positive().max(3_600),
});
export type PluginHook = z.infer<typeof PluginHook>;

/** An MCP server that the harness starts on the machine. */
export const PluginServer = z.object({
  name: PluginPartName,
  command: z.string().min(1).max(4_000),
  args: z.array(z.string().max(10_000)).max(200),
  /** With `${NAME}` for what the session has under that name. */
  env: z.record(z.string().max(200), z.string().max(10_000)),
  /** The variables that it names and that its plugin does not set. */
  needs: z.array(z.string().max(200)).max(100),
});
export type PluginServer = z.infer<typeof PluginServer>;

export const PluginFile = z.object({
  path: PluginFilePath,
  executable: z.boolean().default(false),
  content: z.base64(),
});
export type PluginFile = z.infer<typeof PluginFile>;

/** The one form of a version that is stored, hashed and sent to machines, as JSON in UTF-8. */
export const PluginPackage = z.object({
  name: PluginName,
  skills: z.array(PluginSkill).max(MAX_PLUGIN_PARTS),
  commands: z.array(PluginCommand).max(MAX_PLUGIN_PARTS),
  agents: z.array(PluginAgent).max(MAX_PLUGIN_PARTS),
  hooks: z.array(PluginHook).max(MAX_PLUGIN_PARTS),
  servers: z.array(PluginServer).max(MAX_PLUGIN_PARTS),
  /** All of its files as they are, because its scripts find each other by their place. */
  files: z.array(PluginFile).max(MAX_PLUGIN_FILES),
});
export type PluginPackage = z.infer<typeof PluginPackage>;

export const PluginRemoteServer = z.object({
  name: z.string(),
  url: z.string(),
  /** The headers that it wants, without their values. Missing in versions from before they were read. */
  headers: z.array(z.string()).optional(),
});
export type PluginRemoteServer = z.infer<typeof PluginRemoteServer>;

/** The plugin expects a value of the machine in the address, which a connector cannot fill in. */
export const hasPlaceholder = ({ url }: Pick<PluginRemoteServer, 'url'>): boolean => url.includes('${');

/** How many of its servers can have an address. Each adds its tools to every request to the model. */
export const MAX_PLUGIN_ADDRESSES = 20;

/** What stands in the way of a server that a plugin needs, or `ready`. */
export const PluginServerState = z.enum([
  'ready',
  /** The person has to sign in to its connector, or an administrator for everybody. */
  'needs_sign_in',
  /** The same with a credential that is pasted. */
  'needs_credential',
  /** A program on the machine that names variables which the session does not have. */
  'needs_variables',
  /** There is no connector for its address, for example because somebody deleted the one that was used. */
  'missing',
  /** Its connector is disabled. */
  'disabled',
  /** A setting, or the rights of whoever gave the session the plugin. */
  'not_allowed',
  /** The session has another connector with the same name, which is used. */
  'name_taken',
  /** Its address has a value of the machine in it. */
  'unsupported',
]);
export type PluginServerState = z.infer<typeof PluginServerState>;

/**
 * An MCP server that a plugin needs. It is there exactly as long as the plugin is, and cannot be taken away
 * by itself.
 */
export const PluginServerView = z.object({
  /** The plugin's name for it. */
  name: z.string(),
  /** `machine`: a program that the harness starts. `connector`: at an address, through a connector. */
  place: z.enum(['machine', 'connector']),
  /** Null for a program. */
  url: z.string().nullable(),
  /** The connector that is used for it: the plugin's own, or one with the same address. */
  connector: z
    .object({
      id: Id,
      name: z.string(),
      displayName: z.string(),
      /** It was made for this plugin, and goes with it. */
      own: z.boolean(),
    })
    .nullable(),
  /** Variables that it names: in a session those that are missing, otherwise all. */
  variables: z.array(z.string()),
  state: PluginServerState,
  /** Goes after a colon, without a full stop. Null when it is ready. */
  reason: z.string().nullable(),
});
export type PluginServerView = z.infer<typeof PluginServerView>;

const part = { name: z.string(), description: z.string() };
/** What a plugin consists of, without its texts and files. */
export const PluginContents = z.object({
  description: z.string(),
  /** What the plugin itself says. Null when it says none. */
  version: z.string().nullable(),
  skills: z.array(z.object(part)),
  commands: z.array(z.object({ ...part, argumentHint: z.string() })),
  agents: z.array(z.object(part)),
  hooks: z.array(PluginHook),
  servers: z.array(PluginServer),
  /** Its MCP servers with an address. Sessions reach each of them through a connector, which comes with it. */
  remoteServers: z.array(PluginRemoteServer),
  /** Files that can be run, with a hash each. */
  scripts: z.array(z.object({ path: z.string(), digest: z.string() })),
  /** What it has and no session gets, each with the reason. */
  notes: z.array(z.string()),
  /**
   * Of the hooks, the servers and the scripts, as they are now. Whoever adds or updates the plugin sends it
   * back to say that they have seen them. Null when it runs nothing by itself.
   */
  runs: z.string().nullable(),
});
export type PluginContents = z.infer<typeof PluginContents>;

/** What one harness makes of a plugin. The same for each version of the harness that is supported. */
export const PluginSupport = z.object({
  agents: z.boolean(),
  hookEvents: z.array(PluginHookEvent),
});
export type PluginSupport = z.infer<typeof PluginSupport>;
/** By the kind of the harness. */
export const PluginSupportByHarness = z.record(z.string(), PluginSupport);
export type PluginSupportByHarness = z.infer<typeof PluginSupportByHarness>;

export const PluginSourceKind = SkillSourceKind.exclude(['written']);
export type PluginSourceKind = z.infer<typeof PluginSourceKind>;
export const PluginOrigin = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('upload') }),
  z.object({ kind: z.literal('git'), ...SkillGitOrigin.shape }),
]);
export type PluginOrigin = z.infer<typeof PluginOrigin>;

export const PluginView = z.object({
  id: Id,
  name: z.string(),
  scope: SkillScope,
  /** Set when the scope is `project`. */
  projectId: Id.nullable(),
  /** A disabled one stays in the sessions that have it, but no turn gets it. */
  status: SkillStatus,
  /** New sessions have it unless they choose their plugins themselves. */
  onByDefault: z.boolean(),
  /** Sessions use this one from their next turn on. */
  version: z.number().int().positive(),
  origin: PluginOrigin,
  contents: PluginContents,
  fileCount: z.number().int().nonnegative(),
  bytes: z.number().int().positive(),
  /** Whether the caller may change it. */
  manageable: z.boolean(),
  /** The MCP servers that come with it, as they would be in a new session of the caller. */
  servers: z.array(PluginServerView),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type PluginView = z.infer<typeof PluginView>;
export const PluginList = z.object({
  items: z.array(PluginView),
  nextCursor: z.null(),
  harnesses: PluginSupportByHarness,
});
export type PluginList = z.infer<typeof PluginList>;

export const PluginListQuery = z.object({ projectId: Id.optional() });
export type PluginListQuery = z.infer<typeof PluginListQuery>;

export const PluginVersionView = z.object({
  version: z.number().int().positive(),
  origin: PluginOrigin,
  fileCount: z.number().int().nonnegative(),
  bytes: z.number().int().positive(),
  createdBy: UserRef.nullable(),
  createdAt: Timestamp,
});
export type PluginVersionView = z.infer<typeof PluginVersionView>;

/** A plugin that was found in a repository or in an upload, before anything is stored. */
export const FoundPlugin = z.object({
  /** The folder it is in. */
  path: z.string(),
  /** The nearest name that is allowed. */
  name: z.string(),
  description: z.string(),
  /** Set when it is in another repository, which is looked at by itself. */
  elsewhere: SkillGitSource.nullable(),
  /** Null when it is elsewhere, or cannot be read. */
  contents: PluginContents.nullable(),
  fileCount: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
  /** Why it cannot be added. */
  problem: z.string().nullable(),
});
export type FoundPlugin = z.infer<typeof FoundPlugin>;
export const FoundPlugins = z.object({
  /** Null for an upload. */
  commit: z.string().nullable(),
  items: z.array(FoundPlugin),
  truncated: z.boolean(),
  harnesses: PluginSupportByHarness,
});
export type FoundPlugins = z.infer<typeof FoundPlugins>;

const Commit = z.string().regex(/^[0-9a-f]{40,64}$/);
const placement = {
  name: PluginName,
  scope: SkillScope,
  projectId: Id.optional(),
  onByDefault: z.boolean().default(false),
  /** `runs` of what was shown. Needed for a plugin that runs commands. */
  acknowledge: z.string().max(64).optional(),
};
const rightProject = ({ scope, projectId }: { scope: SkillScope; projectId?: string | undefined }) =>
  (scope === 'project') === (projectId !== undefined);
const WRONG_PROJECT = { path: ['projectId'], error: 'goes with the scope `project`, and only with it' };

/** What somebody chose on their computer: a zip file in base64, or the files of a folder. */
export const PluginUpload = z
  .object({
    zip: z.base64().min(1).optional(),
    files: z.array(PluginFile).min(1).max(MAX_PLUGIN_FILES).optional(),
  })
  .refine(({ zip, files }) => (zip === undefined) !== (files === undefined), {
    path: ['files'],
    error: 'send the files of a folder, or a zip file',
  });
export type PluginUpload = z.infer<typeof PluginUpload>;

export const CreatePlugin = z.discriminatedUnion('from', [
  /** The api reads it again itself, at the commit that was shown. */
  z
    .object({ from: z.literal('git'), ...placement, source: SkillGitSource, commit: Commit })
    .refine(rightProject, WRONG_PROJECT),
  /** The same upload again. `path` is the folder of the plugin in there. */
  z
    .object({
      from: z.literal('upload'),
      ...placement,
      path: z.string().max(400).default(''),
      upload: PluginUpload,
    })
    .refine(rightProject, WRONG_PROJECT),
]);
export type CreatePlugin = z.infer<typeof CreatePlugin>;

export const UpdatePlugin = z.object({
  status: SkillStatus.optional(),
  onByDefault: z.boolean().optional(),
});
export type UpdatePlugin = z.infer<typeof UpdatePlugin>;

/** A file of a plugin, to be read by a person. */
export const PluginFileView = z.object({
  path: z.string(),
  bytes: z.number().int().nonnegative(),
  /** Null for a picture and the like. */
  text: z.string().nullable(),
  truncated: z.boolean(),
});
export type PluginFileView = z.infer<typeof PluginFileView>;

/** What is different between two versions, by name or path. */
export const PluginDifference = z.object({
  added: z.array(z.string()),
  changed: z.array(z.string()),
  removed: z.array(z.string()),
});
export type PluginDifference = z.infer<typeof PluginDifference>;
/** What the repository has now, before anything of it is used. */
export const PluginUpdate = z.object({
  commit: z.string(),
  /** False: there is nothing to update. */
  changed: z.boolean(),
  contents: PluginContents,
  hooks: PluginDifference,
  servers: PluginDifference,
  /** Those with an address. A connector for one that is removed or moves is removed with the update. */
  remoteServers: PluginDifference,
  scripts: PluginDifference,
  /** Skills, commands and subagents. */
  parts: PluginDifference,
});
export type PluginUpdate = z.infer<typeof PluginUpdate>;
export const RefreshPlugin = z.object({
  commit: Commit,
  /** Needed when what it runs is not what it was. */
  acknowledge: z.string().max(64).optional(),
});
export type RefreshPlugin = z.infer<typeof RefreshPlugin>;

export const PluginIds = z
  .array(Id)
  .max(MAX_SESSION_PLUGINS)
  .refine((ids) => new Set(ids).size === ids.length, { error: 'must not name a plugin twice' });
export const PutSessionPlugins = z.strictObject({ pluginIds: PluginIds });
export type PutSessionPlugins = z.infer<typeof PutSessionPlugins>;

export const SessionPluginView = PluginView.pick({
  id: true,
  name: true,
  scope: true,
  status: true,
  version: true,
  contents: true,
}).extend({
  grantedAt: Timestamp,
  /**
   * The session does not get the connectors of the plugin, because whoever gave it the plugin may not use
   * connectors, such as an API token without `connector.use`. Taking it out and choosing it again as
   * somebody who may use them changes that.
   */
  withoutConnectors: z.boolean(),
  /** The MCP servers that it brings, as they are for the owner of the session. */
  servers: z.array(PluginServerView),
});
export type SessionPluginView = z.infer<typeof SessionPluginView>;

/**
 * A plugin that a turn has. The runtime fetches what it does not have yet with `plugin.request`: a
 * `PluginPackage`, whose SHA-256 is `digest`.
 */
export const TurnPlugin = z.object({
  /** Of the version. */
  id: Id,
  name: PluginName,
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().positive(),
  /** Whether the settings let its hooks and its servers run. */
  hooks: z.boolean(),
  servers: z.boolean(),
});
export type TurnPlugin = z.infer<typeof TurnPlugin>;
