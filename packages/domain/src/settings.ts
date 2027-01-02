import {
  ConnectionKind,
  DesktopControl,
  type EffectiveSessionSettings,
  GitHostKind,
  HarnessKind,
  PermissionMode,
  PluginSourceKind,
  PreviewNetwork,
  ReasoningEffort,
  RepositoryAccess,
  RepositoryServers,
  type ResolvedSetting,
  SecretAvailability,
  SETTING_VALUES,
  type SettingCap,
  type SettingChange,
  type SettingDescriptor,
  type SettingEntry,
  SettingKey,
  type SettingRejection,
  SettingScope,
  type SettingTiming,
  type SettingValues,
  SkillSourceKind,
  ToolEffect,
  WhenUnavailable,
} from '@yoke/contracts';
import { coversGitOwner } from './git.ts';
import { coversPorts } from './ports.ts';
import { LIST_PRICES } from './pricing.ts';
import { err, ok, type Result } from './result.ts';

export interface SettingDefinition<Key extends SettingKey = SettingKey> {
  title: string;
  description: string;
  schemaVersion: number;
  type: SettingDescriptor['type'];
  unit?: NonNullable<SettingDescriptor['unit']>;
  /** The harness whose models it is about. */
  harness?: HarnessKind;
  /** For a choice, the strictest first: a value outside a cap falls back to the first one inside. */
  options?: readonly string[];
  /** It falls back to the last one inside instead: what comes nearest to a default that allows the most. */
  cappedToLast?: boolean;
  /** Applies when no scope says anything. Counts as the platform's. */
  default: SettingValues[Key];
  scopes: readonly SettingScope[];
  lockable: boolean;
  capKind: SettingDescriptor['capKind'];
  /** The value of a scope is the bound for the scopes below, which can only take away from it. */
  narrows: boolean;
  /** Whether a list allows an item, when that is more than containing it. */
  covers?: (list: readonly string[], item: string) => boolean;
  /** An empty list means everything, not nothing. */
  emptyMeansAll?: boolean;
  timing: SettingTiming;
}
export type SettingRegistry = { readonly [Key in SettingKey]: SettingDefinition<Key> };

const ALL = SettingScope.options;
const DOWN_TO_USER = ['platform', 'organization', 'project', 'user'] as const;
const DOWN_TO_ORGANIZATION = ['platform', 'organization'] as const;
const DOWN_TO_PROJECT = ['platform', 'organization', 'project'] as const;
const EFFECTS = ['deny', 'ask', 'allow'] as const satisfies readonly ToolEffect[];

const limit = { schemaVersion: 1, type: 'number', lockable: true, capKind: 'max', narrows: false } as const;
/** Millionths of a US dollar, the unit in which costs are stored. */
const cost = { ...limit, unit: 'micros', default: null, timing: 'new_sessions_and_turns' } as const;
const effect = {
  schemaVersion: 1,
  type: 'choice',
  options: EFFECTS,
  default: 'ask',
  lockable: true,
  capKind: 'choices',
  narrows: false,
} as const;

const access = {
  schemaVersion: 1,
  type: 'boolean',
  lockable: true,
  capKind: null,
  narrows: true,
  timing: 'next_action',
} as const;

const git = {
  schemaVersion: 1,
  lockable: true,
  capKind: null,
  narrows: true,
  timing: 'next_action',
} as const;

/** How sessions work in a repository. Nobody is limited by these, so every scope can say its own. */
const gitWork = {
  schemaVersion: 1,
  scopes: DOWN_TO_USER,
  lockable: true,
  capKind: null,
  narrows: false,
  timing: 'next_action',
} as const;

/** The three settings about the models of a harness. One harness's list never limits another's. */
const modelSettings = <Kind extends HarnessKind>(harness: Kind, name: string) => {
  const common = { schemaVersion: 1, harness, capKind: null, timing: 'new_sessions_and_turns' } as const;
  return {
    default: {
      ...common,
      title: `Default model for ${name}`,
      description: 'What a session uses that chooses no model. Locked, sessions cannot choose another one.',
      type: 'model',
      default: null,
      scopes: ALL,
      lockable: true,
      narrows: false,
    },
    effort: {
      ...common,
      title: `Default reasoning effort for ${name}`,
      description:
        'How much the model thinks when a session chooses nothing. Ignored by models without this effort.',
      type: 'choice',
      options: ReasoningEffort.options,
      default: null,
      scopes: ALL,
      lockable: true,
      narrows: false,
    },
    allowed: {
      ...common,
      title: `Allowed models for ${name}`,
      description:
        'The models that sessions may choose. Empty: all of them. A default that is not among them does not count.',
      type: 'list',
      unit: 'models',
      default: [] as string[],
      scopes: DOWN_TO_USER,
      lockable: false,
      narrows: true,
      emptyMeansAll: true,
    },
  } as const;
};
const fakeModels = modelSettings('fake', 'the fake harness');
const claudeModels = modelSettings('claude-code', 'Claude Code');
const codexModels = modelSettings('codex', 'Codex');
const antigravityModels = modelSettings('antigravity', 'Antigravity');

/** Every setting there is. Each of them changes what the platform does; see `timing` for when. */
export const SETTINGS: SettingRegistry = {
  'session.idleTimeoutSeconds': {
    ...limit,
    title: 'Idle timeout',
    description: 'How long a machine stays up without work before it is paused, or destroyed.',
    unit: 'seconds',
    default: 900,
    scopes: ALL,
    timing: 'new_sessions',
  },
  'session.maxLifetimeSeconds': {
    ...limit,
    title: 'Maximum lifetime',
    description: 'How long a machine may exist, even while it works. It is destroyed at the end.',
    unit: 'seconds',
    default: 604_800,
    scopes: ALL,
    timing: 'new_sessions',
  },
  'session.approvalTimeoutSeconds': {
    ...limit,
    title: 'Approval timeout',
    description:
      'How long a tool call, of the harness or of a connector, waits for an answer before it is refused.',
    unit: 'seconds',
    default: 3_600,
    scopes: DOWN_TO_USER,
    timing: 'new_sessions',
  },
  'session.permissionMode': {
    title: 'Permission mode',
    description:
      'Whether the agent uses the tools of its harness without asking (auto), asks before it does (ask), or only reads and proposes (plan), when a session chooses nothing. Connectors keep their own rules. Locked, sessions cannot choose another one.',
    schemaVersion: 1,
    type: 'choice',
    options: PermissionMode.options,
    cappedToLast: true,
    default: 'auto',
    scopes: ALL,
    lockable: true,
    capKind: 'choices',
    narrows: false,
    timing: 'new_sessions_and_turns',
  },
  'harness.enabled': {
    title: 'Harnesses',
    description: 'The coding agents that sessions may use.',
    schemaVersion: 1,
    type: 'list',
    options: HarnessKind.options,
    default: [],
    scopes: ['platform', 'organization', 'project'],
    lockable: false,
    capKind: null,
    narrows: true,
    timing: 'new_sessions_and_turns',
  },
  'harness.allowStoredSubscriptions': {
    title: 'Stored subscription logins',
    description: 'Whether people may store the login of a subscription and use it in sessions.',
    schemaVersion: 1,
    type: 'boolean',
    default: false,
    scopes: DOWN_TO_ORGANIZATION,
    lockable: false,
    capKind: null,
    narrows: true,
    timing: 'new_sessions_and_turns',
  },
  'model.fake.default': fakeModels.default,
  'model.fake.effort': fakeModels.effort,
  'model.fake.allowed': fakeModels.allowed,
  'model.claude-code.default': claudeModels.default,
  'model.claude-code.effort': claudeModels.effort,
  'model.claude-code.allowed': claudeModels.allowed,
  'model.codex.default': codexModels.default,
  'model.codex.effort': codexModels.effort,
  'model.codex.allowed': codexModels.allowed,
  'model.antigravity.default': antigravityModels.default,
  'model.antigravity.effort': antigravityModels.effort,
  'model.antigravity.allowed': antigravityModels.allowed,
  'model.allowCustom': {
    title: 'Models that are not listed',
    description:
      'Whether sessions may name a model that this version of Yoke Plane does not list, for example a new one.',
    schemaVersion: 1,
    type: 'boolean',
    default: true,
    scopes: DOWN_TO_PROJECT,
    lockable: false,
    capKind: null,
    narrows: true,
    timing: 'new_sessions_and_turns',
  },
  'provider.allowedProfileIds': {
    title: 'Provider profiles',
    description: 'The provider profiles that new sessions may use. Empty: every enabled one.',
    schemaVersion: 1,
    type: 'list',
    default: [],
    scopes: ['organization', 'project'],
    lockable: false,
    capKind: null,
    narrows: true,
    emptyMeansAll: true,
    timing: 'new_sessions',
  },
  'provider.defaultProfileId': {
    title: 'Default provider profile',
    description:
      'Where a session runs that chooses no provider profile. Passed over when the profile cannot run the session.',
    schemaVersion: 1,
    type: 'choice',
    default: null,
    scopes: ['organization', 'project'],
    lockable: false,
    capKind: null,
    narrows: false,
    timing: 'new_sessions',
  },
  'connector.defaultEffect': {
    ...effect,
    title: 'Default for connector tools',
    description:
      'What happens to the tools of a connector without a rule, in every permission mode. Used when a connector is added; locked, it cannot be changed there. Existing connectors keep theirs.',
    scopes: DOWN_TO_ORGANIZATION,
    timing: 'next_action',
  },
  'connector.allowPersonal': {
    title: 'Personal connectors',
    description: 'Whether members may add connectors of their own and use them in sessions.',
    schemaVersion: 1,
    type: 'boolean',
    default: true,
    scopes: DOWN_TO_ORGANIZATION,
    lockable: false,
    capKind: null,
    narrows: true,
    timing: 'next_action',
  },
  'connector.allowHarness': {
    ...access,
    // Off by default, which must not keep an organization from turning it on. A lock does.
    narrows: false,
    title: 'Connectors that the harness connects to',
    description:
      'For MCP servers that only admit official clients, such as Claude Code. Each person signs in once. The platform then keeps an access that the server gave to the vendor’s program for that person, and gives it to this program in that person’s own sessions only. The agent there can read it, the calls do not pass the connector gateway, and the terms of the server may not allow it: check them before you turn this on.',
    default: false,
    scopes: DOWN_TO_ORGANIZATION,
  },
  'skill.allowPersonal': {
    ...access,
    title: 'Personal skills',
    description:
      'Whether members may add skills of their own and use them in sessions. Turned off, no turn gets one.',
    default: true,
    scopes: DOWN_TO_ORGANIZATION,
  },
  'skill.allowedSources': {
    ...access,
    title: 'Where skills come from',
    description:
      'Whether skills may be written here, uploaded, or imported from a repository. Skills that exist already stay as they are.',
    type: 'list',
    options: SkillSourceKind.options,
    default: SkillSourceKind.options,
    scopes: DOWN_TO_ORGANIZATION,
  },
  'skill.maxBytes': {
    ...limit,
    title: 'Largest skill',
    description: 'How large the instructions and all files of one skill may be together.',
    unit: 'bytes',
    default: 1024 * 1024,
    scopes: DOWN_TO_ORGANIZATION,
    timing: 'next_action',
  },
  'plugin.enabled': {
    ...access,
    title: 'Plugins',
    description:
      'Whether sessions may have plugins. Turned off, no turn gets one, and nobody can add any. Those that exist are kept.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'plugin.allowPersonal': {
    ...access,
    title: 'Personal plugins',
    description:
      'Whether members may add plugins of their own and use them in sessions. Turned off, only administrators add plugins.',
    default: true,
    scopes: DOWN_TO_ORGANIZATION,
  },
  'plugin.allowHooks': {
    ...access,
    title: 'Hooks of plugins',
    description:
      'Whether the hooks of plugins run on the machines of sessions. They run commands at certain moments, and nobody is asked.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'plugin.allowServers': {
    ...access,
    title: 'MCP servers of plugins',
    description:
      'Whether sessions get the MCP servers of plugins. The rules for tools apply to what they offer. Turned off, nobody can add a plugin that needs one, or give it to a session.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'plugin.allowedSources': {
    ...access,
    title: 'Where plugins come from',
    description:
      'Whether plugins may be uploaded, or imported from a repository. Plugins that exist already stay as they are.',
    type: 'list',
    options: PluginSourceKind.options,
    default: PluginSourceKind.options,
    scopes: DOWN_TO_ORGANIZATION,
  },
  'plugin.allowedOwners': {
    ...git,
    title: 'Owners of plugin repositories',
    description:
      'The users, organizations and groups whose repositories plugins may be imported from, for example github/acme or gitlab/group. Empty: all of them.',
    type: 'list',
    unit: 'git_owners',
    default: [],
    scopes: DOWN_TO_ORGANIZATION,
    covers: coversGitOwner,
    emptyMeansAll: true,
  },
  'plugin.maxBytes': {
    ...limit,
    title: 'Largest plugin',
    description: 'How large all files of one plugin may be together.',
    unit: 'bytes',
    default: 8 * 1024 * 1024,
    scopes: DOWN_TO_ORGANIZATION,
    timing: 'next_action',
  },
  'harness.machineServers': {
    ...access,
    title: 'MCP servers added on the machine',
    description:
      'Whether the agent also uses MCP servers that somebody added to its own program on the machine of a session, for example with “claude mcp add” in a terminal. They follow the permission mode, like the other tools of the harness, and do not pass the connector gateway.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'harness.repositoryServers': {
    ...access,
    narrows: false,
    title: 'MCP servers of repositories',
    description:
      'What happens to MCP servers that a file of a repository names, such as .mcp.json. They can start programs on the machine: they are ignored, offered in the session until its owner enables them, or used without asking.',
    type: 'choice',
    options: RepositoryServers.options,
    default: 'offer',
    scopes: DOWN_TO_PROJECT,
    capKind: 'choices',
  },
  'tools.builtinEffect': {
    ...effect,
    // The permission mode of the session decides, unless this says that nothing runs unasked.
    default: 'allow',
    cappedToLast: true,
    title: 'Built-in tools',
    description:
      'The most that a session may do with the tools of the harness itself, such as its shell. “Ask” makes the auto mode impossible, “Deny” turns them off in every mode.',
    scopes: DOWN_TO_USER,
    timing: 'new_sessions',
  },
  'quota.maxConcurrentSessionsPerUser': {
    ...limit,
    title: 'Sessions at once, per person',
    description: 'How many sessions of one person may have a machine at the same time. Paused ones count.',
    unit: 'sessions',
    default: null,
    scopes: DOWN_TO_ORGANIZATION,
    timing: 'new_sessions_and_machines',
  },
  'quota.maxConcurrentSessionsPerOrganization': {
    ...limit,
    title: 'Sessions at once, in total',
    description: 'How many sessions may have a machine at the same time. Paused ones count.',
    unit: 'sessions',
    default: null,
    scopes: DOWN_TO_ORGANIZATION,
    timing: 'new_sessions_and_machines',
  },
  'budget.monthlyMachineHours': {
    ...limit,
    title: 'Machine hours per month',
    description:
      'Running hours of all machines in a calendar month (UTC). At the limit no machine starts or wakes up; those that run go on.',
    unit: 'hours',
    default: null,
    scopes: DOWN_TO_ORGANIZATION,
    timing: 'new_sessions_and_machines',
  },
  'budget.monthlyCostMicros': {
    ...cost,
    title: 'Cost per month, in total',
    description:
      'What turns with API keys may cost in a calendar month (UTC), everybody together. At the limit no such turn starts; those that run go on. Subscriptions cost nothing here.',
    scopes: DOWN_TO_ORGANIZATION,
  },
  'budget.monthlyCostMicrosPerProject': {
    ...cost,
    title: 'Cost per month, per project',
    description:
      'What turns with API keys may cost in one project in a calendar month (UTC). Set for the organization, each project gets as much.',
    scopes: DOWN_TO_PROJECT,
  },
  'budget.monthlyCostMicrosPerUser': {
    ...cost,
    title: 'Cost per month, per person',
    description:
      'What the turns of one person with API keys may cost in a calendar month (UTC), in all projects together. People can lower it for themselves.',
    scopes: ['platform', 'organization', 'user'],
    capKind: null,
    narrows: true,
  },
  'api.tokensEnabled': {
    title: 'API tokens',
    description:
      'Whether API tokens work: for the public API and the MCP endpoint. Turned off, existing ones stop at once.',
    schemaVersion: 1,
    type: 'boolean',
    default: true,
    scopes: ['platform', 'organization', 'user'],
    lockable: true,
    capKind: null,
    narrows: true,
    timing: 'next_action',
  },
  'api.maxTokenLifetimeDays': {
    ...limit,
    title: 'Longest life of an API token',
    description: 'New tokens expire after this many days at the latest. Existing ones keep their date.',
    unit: 'days',
    default: 365,
    scopes: DOWN_TO_ORGANIZATION,
    timing: 'next_action',
  },
  'invitation.lifetimeDays': {
    ...limit,
    title: 'Life of an invitation',
    description: 'New invitations expire after this many days. Existing ones keep their date.',
    unit: 'days',
    default: 14,
    scopes: DOWN_TO_ORGANIZATION,
    timing: 'next_action',
  },
  'access.terminalEnabled': {
    ...access,
    title: 'Web terminal',
    description:
      'Whether people may open a terminal in the machines of their sessions. Turned off, open ones end at once.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'access.portForwardingEnabled': {
    ...access,
    title: 'Port forwarding',
    description:
      'Whether people may connect to ports of the machines of their sessions, through the platform. Turned off, open connections end at once.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'access.allowedPorts': {
    ...access,
    title: 'Ports for forwarding',
    description: 'The ports that may be connected to, for example 3000 or 8000-8999.',
    type: 'list',
    unit: 'ports',
    default: ['1-65535'],
    scopes: DOWN_TO_PROJECT,
    covers: coversPorts,
  },
  'access.publicPortsEnabled': {
    ...access,
    // Off by default, which must not keep an organization from turning it on. A lock does.
    narrows: false,
    title: 'Public ports',
    description:
      'Whether people may share a port of a machine with everybody who has its address, without signing in. Turned off, such pages end at once.',
    default: false,
    scopes: DOWN_TO_PROJECT,
  },
  'access.sshEnabled': {
    ...access,
    title: 'SSH and editors',
    description:
      'Whether people may reach the machines of their sessions with SSH and with an editor on their computer. Needs the web terminal to be allowed too. Turned off, open connections end at once.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'access.sshNamesEnabled': {
    ...access,
    title: 'One-time SSH names',
    description:
      'Whether Open in editor and the SSH command work without a key: they then use a name that lets in whoever has it, until it ends. Turned off, only SSH keys that people registered open a session, each person has to add one first, and names given out before stop working at once.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'access.maxGrantSeconds': {
    ...limit,
    title: 'Longest access',
    description:
      'How long a terminal, a shared port or an SSH login may stay open before it has to be opened anew.',
    unit: 'seconds',
    default: 28_800,
    scopes: DOWN_TO_PROJECT,
    timing: 'next_action',
  },
  'access.adminsMayOpen': {
    ...access,
    // Off by default, which must not keep an organization from turning it on. A lock does.
    narrows: false,
    title: 'Access for admins',
    description:
      'Whether admins may open terminals and ports in the sessions of other people. They act there with the files and logins of that session.',
    default: false,
    scopes: DOWN_TO_ORGANIZATION,
  },
  'access.terminalInputIsActivity': {
    ...access,
    narrows: false,
    title: 'Typing keeps a machine awake',
    description:
      'Whether input in a terminal counts as activity for the idle timeout. An open terminal without input never does.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'access.desktopEnabled': {
    ...access,
    title: 'Desktop',
    description:
      'Whether people may open the desktop of the machines of their sessions in the browser. Turned off, open ones end at once.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'access.desktopControl': {
    ...access,
    narrows: false,
    title: 'Use of the desktop',
    description:
      'Whether people use a desktop with their keyboard and pointer (drive), only watch until they take over (watch first), or never do more than watch (watch only).',
    type: 'choice',
    options: DesktopControl.options.toReversed(),
    cappedToLast: true,
    default: 'drive',
    scopes: DOWN_TO_PROJECT,
    capKind: 'choices',
  },
  'access.desktopClipboard': {
    ...access,
    title: 'Clipboard of the desktop',
    description:
      'Whether copied text goes between a desktop and the computer of who uses it, both ways. Turned off, desktops that were opened with it end at once.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'access.agentBrowser': {
    ...access,
    title: 'Agents use the browser of the desktop',
    description:
      'Whether agents may use the browser on the desktop of their machine, with every site that somebody signed in to there. People keep it. It counts from the next message on.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'access.desktopWatching': {
    ...access,
    // Off by default, like the access of admins.
    narrows: false,
    title: 'Others may watch the desktop',
    description:
      'Whether everybody who can read a session may also watch the desktop of its machine, without using it. They see what is on it, also in a browser that is signed in somewhere.',
    default: false,
    scopes: DOWN_TO_ORGANIZATION,
  },
  'access.desktopIdleSeconds': {
    ...limit,
    title: 'Unused desktop',
    description:
      'After this time without keyboard or pointer the connection to a desktop is closed. What runs on it goes on.',
    unit: 'seconds',
    default: 1_800,
    scopes: DOWN_TO_PROJECT,
    timing: 'next_action',
  },
  'access.desktopIsActivity': {
    ...access,
    narrows: false,
    title: 'An open desktop keeps a machine awake',
    description:
      'Whether a machine counts as in use while its owner looks at its desktop. Closing it, or leaving it unused for too long, ends that. People who only watch the session of somebody else never keep it awake.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'git.enabledHosts': {
    ...git,
    title: 'Git hosts',
    description:
      'Where sessions may have repositories from. Taken away, machines get no more credentials for a host at once.',
    type: 'list',
    options: GitHostKind.options,
    default: GitHostKind.options,
    scopes: DOWN_TO_PROJECT,
  },
  'git.allowPersonalTokens': {
    ...git,
    title: 'Personal access tokens',
    description:
      'Whether people may connect a git account by pasting a token of their own. Turned off, accounts connected like that stop at once.',
    type: 'boolean',
    default: true,
    scopes: DOWN_TO_ORGANIZATION,
  },
  'git.allowPublicUrls': {
    ...git,
    title: 'Public repositories by address',
    description: 'Whether sessions may clone a public repository without a git account.',
    type: 'boolean',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'git.allowedOwners': {
    ...git,
    title: 'Owners of repositories',
    description:
      'The people and organizations whose repositories may be used, for example github/acme or gitlab/group. Empty: all of them.',
    type: 'list',
    unit: 'git_owners',
    default: [],
    scopes: DOWN_TO_PROJECT,
    covers: coversGitOwner,
    emptyMeansAll: true,
  },
  'git.repositoryAccess': {
    title: 'Repositories that a session reaches',
    description:
      'What git in a session may sign in to: the repositories that were chosen for it (selected), or every one that the git account of its owner reaches (account). The owners of repositories that are allowed count either way.',
    schemaVersion: 1,
    type: 'choice',
    options: RepositoryAccess.options,
    default: 'selected',
    scopes: DOWN_TO_USER,
    lockable: true,
    capKind: 'choices',
    narrows: false,
    timing: 'next_action',
  },
  'git.machineToken': {
    ...git,
    title: 'GITHUB_TOKEN on machines',
    description:
      'Whether sessions get GITHUB_TOKEN and GH_TOKEN from the GitHub connection of their owner, for gh, private packages and scripts. The token can do what the connection may do for that person, which can be more than the repositories of the session. It is left out where Repositories that a session reaches was set to selected, or where the owners of repositories are limited.',
    type: 'boolean',
    default: true,
    scopes: DOWN_TO_USER,
  },
  'git.branchPerSession': {
    ...gitWork,
    title: 'A branch for each session',
    description:
      'Whether a session with a git account works on a branch of its own, made when the repository is cloned. The product commits and pushes only there.',
    type: 'boolean',
    default: true,
    timing: 'new_sessions',
  },
  'git.branchPattern': {
    ...gitWork,
    title: 'Names of branches',
    description:
      'What the branch of a session is called. {id} is a short id of the session, {title} its title in small letters.',
    type: 'text',
    default: 'yoke/{id}-{title}',
    timing: 'new_sessions',
  },
  'git.commitName': {
    ...gitWork,
    title: 'Name in commits',
    description: 'Whom commits of sessions are attributed to. Not set: the name of the git account.',
    type: 'text',
    default: null,
  },
  'git.commitEmail': {
    ...gitWork,
    title: 'Email address in commits',
    description:
      'The address in commits of sessions, which everybody who reads the repository sees. Not set: the address of the git account at the host that hides the real one.',
    type: 'text',
    default: null,
  },
  'git.draftPullRequests': {
    ...gitWork,
    title: 'Pull requests as drafts',
    description: 'Whether a pull request starts as a draft unless the person says otherwise.',
    type: 'boolean',
    default: true,
  },
  'connections.allowPersonal': {
    ...access,
    title: 'Personal connections',
    description:
      'Whether members may add connections of their own, which only their sessions get. Turned off, turns start without them.',
    default: true,
    scopes: DOWN_TO_ORGANIZATION,
  },
  'connections.enabledKinds': {
    ...git,
    title: 'Kinds of connections',
    description:
      'What sessions may be connected to. Taken away, turns start without such a connection, and nothing new is given out for it.',
    type: 'list',
    options: ConnectionKind.options,
    default: [...ConnectionKind.options],
    scopes: DOWN_TO_PROJECT,
  },
  'connections.whenUnavailable': {
    ...git,
    narrows: false,
    title: 'When a connection does not work',
    description:
      'What happens to a turn whose connection cannot be used, for example because a sign-in expired: as each connection says (as_set), it always starts without it (continue), or it never does (refuse).',
    type: 'choice',
    options: WhenUnavailable.options,
    default: 'as_set',
    scopes: DOWN_TO_PROJECT,
  },
  'secrets.availability': {
    title: 'Where connections are available',
    description:
      'Whether the values of connections are on the whole machine of a session, with its terminal, SSH, editors and what runs in the background (machine), or only in what the agent runs during a turn (turn). Everybody who may use the machine can read what is there.',
    schemaVersion: 1,
    type: 'choice',
    options: SecretAvailability.options,
    cappedToLast: true,
    default: 'machine',
    scopes: DOWN_TO_USER,
    lockable: true,
    capKind: 'choices',
    narrows: false,
    timing: 'next_action',
  },
  'connections.maxCredentialSeconds': {
    ...limit,
    title: 'Longest life of temporary credentials',
    description:
      'Keys of AWS and tokens of Vault that sessions get end after this at the latest. Keys that AWS gave out cannot be called back, so this is how long one works that was taken from a machine.',
    unit: 'seconds',
    default: 3_600,
    scopes: DOWN_TO_PROJECT,
    timing: 'next_action',
  },
  'chat.images.enabled': {
    ...access,
    title: 'Images in messages',
    description:
      'Whether people may send images to the agent. Images that were sent before can still be looked at.',
    default: true,
    scopes: DOWN_TO_USER,
  },
  'chat.images.maxBytes': {
    ...limit,
    title: 'Largest image',
    description: 'How large one image of a message may be.',
    unit: 'bytes',
    default: 5 * 1024 * 1024,
    scopes: DOWN_TO_USER,
    timing: 'next_action',
  },
  'chat.images.maxPerMessage': {
    ...limit,
    title: 'Images per message',
    description: 'How many images one message may have.',
    unit: 'images',
    default: 6,
    scopes: DOWN_TO_USER,
    timing: 'next_action',
  },
  'workspace.filesEnabled': {
    ...access,
    title: 'Files in the web app',
    description:
      'Whether people may look at the files and the history on the machines of their sessions in the web app. What the session produced can be looked at without it.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'workspace.maxViewBytes': {
    ...limit,
    title: 'Largest file to look at',
    description: 'How much of a file is shown. Of a longer one it is the beginning.',
    unit: 'bytes',
    default: 1024 * 1024,
    scopes: DOWN_TO_PROJECT,
    timing: 'next_action',
  },
  'workspace.maxDownloadBytes': {
    ...limit,
    title: 'Largest file to download',
    description: 'How large a file may be that somebody downloads from the machine of a session.',
    unit: 'bytes',
    default: 100 * 1024 * 1024,
    scopes: DOWN_TO_PROJECT,
    timing: 'next_action',
  },
  'workspace.previewNetwork': {
    ...access,
    narrows: false,
    title: 'What a shown page may load',
    description:
      'HTML that an agent wrote is shown apart from the product. It may load pictures, fonts and styles from any site and scripts of public libraries (media), also send requests to any site (open), or load nothing from outside (closed). What a page loads can tell that site what is on the page.',
    type: 'choice',
    options: PreviewNetwork.options.toReversed(),
    cappedToLast: true,
    default: 'media',
    scopes: DOWN_TO_PROJECT,
    capKind: 'choices',
  },
  'workspace.artifactsEnabled': {
    ...access,
    title: 'Artifacts',
    description:
      'Whether files that an agent hands over are copied from the machine and kept with the session. What was kept before stays.',
    default: true,
    scopes: DOWN_TO_PROJECT,
  },
  'workspace.maxArtifactBytes': {
    ...limit,
    title: 'Largest artifact',
    description: 'How large one file may be that is kept with the session.',
    unit: 'bytes',
    default: 10 * 1024 * 1024,
    scopes: DOWN_TO_PROJECT,
    timing: 'next_action',
  },
  'workspace.maxArtifactBytesPerSession': {
    ...limit,
    title: 'Artifacts of one session',
    description: 'How much space the files may take that are kept with one session.',
    unit: 'bytes',
    default: 100 * 1024 * 1024,
    scopes: DOWN_TO_PROJECT,
    timing: 'next_action',
  },
  'restore.budgetChars': {
    ...limit,
    title: 'Earlier conversation on a new machine',
    description:
      'How much of the conversation the agent gets back when a session continues on a new machine. The newest messages come first.',
    unit: 'characters',
    default: 100_000,
    scopes: DOWN_TO_USER,
    timing: 'next_action',
  },
  'restore.summaryChars': {
    ...limit,
    title: 'Summary of older conversation',
    description:
      'How much of that may go to a summary of the messages that do not fit, up to half of it. 0: no summary.',
    unit: 'characters',
    default: 8_000,
    scopes: DOWN_TO_USER,
    timing: 'next_action',
  },
  'usage.hourlyRateMicros': {
    title: 'Hourly rates',
    description: 'Your own estimate of what an hour costs, by provider profile. Only used in usage reports.',
    schemaVersion: 1,
    type: 'rates',
    unit: 'micros_per_hour',
    default: {},
    scopes: ['organization'],
    lockable: false,
    capKind: null,
    narrows: false,
    timing: 'next_action',
  },
  'usage.liveLimits': {
    title: 'Live limits of subscriptions',
    description:
      'Whether the vendor is asked how much of a plan is used when somebody opens its limits, with the stored login of that person. Turned off, the numbers are those of the last turn.',
    schemaVersion: 1,
    type: 'boolean',
    default: true,
    scopes: ['platform', 'organization', 'user'],
    lockable: true,
    capKind: null,
    narrows: true,
    timing: 'next_action',
  },
  'usage.modelPrices': {
    title: 'Model prices',
    description:
      'What a million tokens cost, for turns whose harness does not say what they cost. Your own list replaces the one above it as a whole. Turns that already have a cost keep it.',
    schemaVersion: 1,
    type: 'prices',
    unit: 'micros_per_million_tokens',
    default: { ...LIST_PRICES },
    scopes: DOWN_TO_ORGANIZATION,
    lockable: true,
    capKind: null,
    narrows: false,
    timing: 'next_action',
  },
};

/** Fixed when a session is created and kept with it, whatever happens to the settings later. */
export const SESSION_SETTINGS = [
  'session.idleTimeoutSeconds',
  'session.maxLifetimeSeconds',
  'session.approvalTimeoutSeconds',
  'tools.builtinEffect',
] as const satisfies readonly SettingKey[];
export type SessionSettingKey = (typeof SESSION_SETTINGS)[number];

/** A value that a session was created with. Sessions from before it was stored have the default. */
export const heldSetting = <Key extends SessionSettingKey>(
  { settings }: Pick<EffectiveSessionSettings, 'settings'>,
  key: Key,
): SettingValues[Key] =>
  settings?.[key] === undefined ? SETTINGS[key].default : (settings[key].value as SettingValues[Key]);

/** The registry in the form that clients get. */
export function describeSetting(key: SettingKey, registry: SettingRegistry = SETTINGS): SettingDescriptor {
  const definition: SettingDefinition = registry[key];
  const range = numberRange(key);
  return {
    key,
    title: definition.title,
    description: definition.description,
    schemaVersion: definition.schemaVersion,
    type: definition.type,
    unit: definition.unit ?? null,
    harness: definition.harness ?? null,
    nullable: SETTING_VALUES[key].safeParse(null).success,
    minimum: range?.minimum ?? null,
    maximum: range?.maximum ?? null,
    options: definition.options ? [...definition.options] : null,
    default: definition.default,
    scopes: [...definition.scopes],
    lockable: definition.lockable,
    capKind: definition.capKind,
    narrows: definition.narrows,
    timing: definition.timing,
  };
}

function numberRange(key: SettingKey): { minimum: number | null; maximum: number | null } | undefined {
  const schema = SETTING_VALUES[key];
  const number = schema.type === 'nullable' ? schema.unwrap() : schema;
  return number.type === 'number' ? { minimum: number.minValue, maximum: number.maxValue } : undefined;
}

/** What one scope says about the settings. */
export interface SettingLayer {
  scope: SettingScope;
  entries: Partial<Record<SettingKey, SettingEntry>>;
}
export type Resolved<Value = unknown> = Omit<ResolvedSetting, 'value'> & { value: Value };
export type ResolvedSettings = { [Key in SettingKey]: Resolved<SettingValues[Key]> };

const rank = (scope: SettingScope) => ALL.indexOf(scope);
const isWords = (value: unknown): value is string[] => Array.isArray(value);

/** Whether a value is inside the bound that a broader scope set. */
export function isWithin(
  definition: SettingDefinition,
  value: unknown,
  cap: SettingCap | undefined,
): boolean {
  if (cap === undefined) return true;
  if (cap === false) return value === false;
  if (typeof cap === 'number') return typeof value === 'number' && value <= cap;
  if (!isWords(value)) return cap.includes(value as string);
  if (definition.emptyMeansAll && value.length === 0) return false;
  return value.every((item) => allowsItem(definition, cap, item));
}

const allowsItem = ({ covers }: SettingDefinition, list: readonly string[], item: string): boolean =>
  covers?.(list, item) ?? list.includes(item);

/** The nearest value inside the bound. Never a wider one. */
function clamp(definition: SettingDefinition, value: unknown, cap: SettingCap | undefined): unknown {
  if (cap === undefined || isWithin(definition, value, cap)) return value;
  if (!isWords(cap)) return cap;
  if (!isWords(value)) {
    const inside = definition.options?.filter((option) => cap.includes(option)) ?? cap;
    return inside.at(definition.cappedToLast ? -1 : 0);
  }
  const left = value.filter((item) => allowsItem(definition, cap, item));
  // An empty list would allow everything.
  return left.length === 0 && definition.emptyMeansAll ? cap : left;
}

/** The bound that a value sets for the scopes below, for settings that only narrow. */
function boundOf(definition: SettingDefinition, value: unknown): SettingCap | undefined {
  if (value === false || typeof value === 'number') return value;
  if (!isWords(value) || (definition.emptyMeansAll && value.length === 0)) return undefined;
  return value;
}

/** Never empty: a setting always has a value. */
function tighter(
  { options = [] }: SettingDefinition,
  cap: SettingCap | undefined,
  next: SettingCap,
): SettingCap {
  if (typeof cap === 'number' && typeof next === 'number') return Math.min(cap, next);
  if (!isWords(cap) || !isWords(next)) return next;
  const both = cap.filter((option) => next.includes(option));
  // The broader one came later and leaves nothing of the other. It counts, and its strictest choice comes nearest.
  return both.length > 0 ? both : options.filter((option) => cap.includes(option)).slice(0, 1);
}

/** Walks from the platform down. A lock or a cap binds every scope below it, never its own. */
function resolveOne(
  definition: SettingDefinition,
  entries: readonly { scope: SettingScope; entry: SettingEntry }[],
): Resolved {
  let value: unknown = definition.default;
  let source: SettingScope = 'platform';
  let lockedBy: SettingScope | undefined;
  let cap = definition.narrows ? boundOf(definition, value) : undefined;
  let cappedBy: SettingScope | undefined = cap === undefined ? undefined : 'platform';
  let capped = false;
  for (const { scope, entry } of entries) {
    if (entry.value !== undefined && !lockedBy) {
      // The platform's own value replaces the default, which therefore is no bound for it.
      const bound = definition.narrows && scope !== 'platform' ? cap : undefined;
      capped = !isWithin(definition, entry.value, bound);
      value = clamp(definition, entry.value, bound);
      source = scope;
      if (definition.narrows) {
        cap = boundOf(definition, value);
        cappedBy = cap === undefined ? undefined : scope;
      }
    }
    if (entry.cap !== undefined && definition.capKind && !lockedBy) {
      const next = tighter(definition, cap, entry.cap);
      if (JSON.stringify(next) !== JSON.stringify(cap)) cappedBy = scope;
      cap = next;
    }
    if (entry.locked) lockedBy ??= scope;
  }
  if (!definition.narrows && !isWithin(definition, value, cap)) {
    value = clamp(definition, value, cap);
    source = cappedBy ?? source;
    capped = true;
  }
  return {
    value,
    source,
    capped,
    ...(lockedBy && { lockedBy }),
    ...(cap !== undefined && { cap }),
    ...(cappedBy && { cappedBy }),
  };
}

export function resolveSettings(
  layers: readonly SettingLayer[],
  registry: SettingRegistry = SETTINGS,
): ResolvedSettings {
  const ordered = [...layers].sort((a, b) => rank(a.scope) - rank(b.scope));
  const resolve = (key: SettingKey) =>
    resolveOne(
      registry[key],
      ordered.flatMap(({ scope, entries }) => {
        const entry = entries[key];
        return entry ? [{ scope, entry }] : [];
      }),
    );
  return Object.fromEntries(SettingKey.options.map((key) => [key, resolve(key)])) as ResolvedSettings;
}

/** What the deployment's environment says, for the settings that its administrators did not set. */
export function withPlatformDefaults(
  layers: readonly SettingLayer[],
  defaults: Partial<SettingValues>,
): SettingLayer[] {
  const stored = layers.find(({ scope }) => scope === 'platform')?.entries ?? {};
  const entries = Object.fromEntries(
    Object.entries(defaults).map(([key, value]) => [
      key,
      { value, locked: false, ...stored[key as SettingKey] },
    ]),
  );
  return [
    { scope: 'platform', entries: { ...stored, ...entries } },
    ...layers.filter(({ scope }) => scope !== 'platform'),
  ];
}

/** The layers above a scope. */
export const layersAbove = (layers: readonly SettingLayer[], scope: SettingScope): SettingLayer[] =>
  layers.filter((layer) => rank(layer.scope) < rank(scope));

const show = (cap: SettingCap) =>
  isWords(cap) ? (cap.length > 0 ? cap.join(', ') : 'nothing') : String(cap);

/**
 * Checks one change against its setting and against the scopes above it, and returns what the scope
 * will say about the setting. Null: nothing any more. `layers` may include the scope itself and
 * scopes below it; those below do not matter.
 */
export function validateChange(
  registry: SettingRegistry,
  layers: readonly SettingLayer[],
  change: SettingChange & { scope: SettingScope },
): Result<SettingEntry | null, SettingRejection> {
  const { key, scope } = change;
  const definition: SettingDefinition = registry[key];
  const reject = (rejection: Omit<SettingRejection, 'key'>) => err({ key, ...rejection });

  if (!definition.scopes.includes(scope)) {
    return reject({ reason: 'scope_not_allowed', message: `${key} cannot be set for one ${scope}` });
  }
  if (change.locked && !definition.lockable) {
    return reject({ reason: 'not_lockable', message: `${key} cannot be locked` });
  }
  const parsed = change.value === undefined ? undefined : SETTING_VALUES[key].safeParse(change.value);
  if (parsed?.success === false) {
    const [issue] = parsed.error.issues;
    return reject({ reason: 'invalid_value', message: `${key}: ${issue?.message ?? 'invalid value'}` });
  }
  if (change.cap !== undefined && change.cap !== null) {
    if (!definition.capKind) return reject({ reason: 'no_cap', message: `${key} takes no cap` });
    if (!isCap(definition, key, change.cap)) {
      return reject({ reason: 'invalid_value', message: `${key}: invalid cap` });
    }
  }

  const above = resolveSettings(layersAbove(layers, scope), registry)[key];
  if (above.lockedBy) {
    const message = `${key} is locked at ${above.lockedBy} scope`;
    return reject({ reason: 'locked', message, causedBy: above.lockedBy });
  }
  // The default of the platform is no bound for the platform itself.
  const { cap, cappedBy } = scope === 'platform' ? {} : above;
  const tooWide =
    (parsed !== undefined && !isWithin(definition, parsed.data, cap)) ||
    (change.cap !== undefined && change.cap !== null && !capWithin(change.cap, cap));
  if (tooWide && cap !== undefined && cappedBy) {
    const message = `${key} exceeds the ${cappedBy} cap of ${show(cap)}`;
    return reject({ reason: 'over_cap', message, causedBy: cappedBy, cap });
  }

  const before = layers.find((layer) => layer.scope === scope)?.entries[key];
  const value = change.clear ? undefined : parsed ? parsed.data : before?.value;
  const nextCap = change.cap === undefined ? before?.cap : (change.cap ?? undefined);
  const entry: SettingEntry = {
    ...(value !== undefined && { value }),
    locked: change.locked ?? before?.locked ?? false,
    ...(nextCap !== undefined && { cap: nextCap }),
  };
  return ok(entry.value === undefined && !entry.locked && entry.cap === undefined ? null : entry);
}

/** A number for `max`, some of the options for `choices`. */
function isCap({ capKind, options }: SettingDefinition, key: SettingKey, cap: SettingCap): boolean {
  if (capKind === 'max') return typeof cap === 'number' && SETTING_VALUES[key].safeParse(cap).success;
  return isWords(cap) && cap.length > 0 && cap.every((option) => options?.includes(option));
}

const capWithin = (cap: SettingCap, bound: SettingCap | undefined): boolean =>
  bound === undefined ||
  (typeof cap === 'number' && typeof bound === 'number' && cap <= bound) ||
  (isWords(cap) && isWords(bound) && cap.every((option) => bound.includes(option)));

/** Whether a value held below a scope stops counting, or is cut down, because of what applies there. */
export const isOverridden = (key: SettingKey, held: unknown, { lockedBy, cap, value }: Resolved): boolean =>
  lockedBy ? JSON.stringify(held) !== JSON.stringify(value) : !isWithin(SETTINGS[key], held, cap);
