import {
  ConnectionKind,
  type CostBudget,
  CreateInvitation,
  type EditableSettingScope,
  GitHostKind,
  RepositoryAccess,
  SecretAvailability,
  type Invitation,
  type HarnessKind,
  type Me,
  type Member,
  type ModelPrice,
  PermissionMode,
  ReasoningEffort,
  type ResolvedSetting,
  type Role,
  RollbackSettings,
  SETTING_VALUES,
  type SettingCap,
  type SettingChange,
  type SettingDescriptor,
  type SettingEntry,
  type SettingKey,
  SettingKey as Keys,
  type SettingRejection,
  SettingScope,
  type SettingsHistoryEntry,
  type SettingsPreview,
  type SettingsView,
  type TokenReport,
  RepositoryServers,
  WhenUnavailable,
  type TokenUsageRow,
  UpdateMember,
  UpdatePlatformSettings,
  UpdateSettings,
  UsageQuery,
  type UsageReport,
  type UsageRow,
} from '@yoke/contracts';
import {
  COLLEAGUE_ID,
  demoId,
  LIMITS,
  personOf,
  PROJECT_ID,
  sessions,
  timestamps,
  USER_ID,
} from './demo-data.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Described = Omit<SettingDescriptor, 'key' | 'schemaVersion' | 'minimum' | 'maximum'>;
const described = (
  title: string,
  description: string,
  setting: Partial<Described> & Pick<Described, 'type' | 'default' | 'scopes' | 'timing'>,
): Described => ({
  title,
  description,
  unit: null,
  harness: null,
  nullable: false,
  options: null,
  lockable: false,
  capKind: null,
  narrows: false,
  ...setting,
});

const TO_ORGANIZATION: SettingScope[] = ['platform', 'organization'];
const TO_PROJECT: SettingScope[] = [...TO_ORGANIZATION, 'project'];
const TO_USER: SettingScope[] = [...TO_PROJECT, 'user'];
const EFFECTS = ['deny', 'ask', 'allow'];
const limit = { type: 'number', lockable: true, capKind: 'max' } as const;
const cost = {
  ...limit,
  unit: 'micros',
  nullable: true,
  default: null,
  timing: 'new_sessions_and_turns',
} as const;
const access = {
  type: 'boolean',
  default: true,
  lockable: true,
  narrows: true,
  timing: 'next_action',
} as const satisfies Partial<Described>;
const gitWork = { lockable: true, scopes: TO_USER, timing: 'next_action' } as const;
const effect = {
  type: 'choice',
  options: EFFECTS,
  default: 'ask',
  lockable: true,
  capKind: 'choices',
} as const satisfies Partial<Described>;

const modelSettings = (harness: HarnessKind, name: string): [Described, Described, Described] => [
  described(
    `Default model for ${name}`,
    'What a session uses that chooses no model. Locked, sessions cannot choose another one.',
    {
      ...{ type: 'model', harness, nullable: true, default: null, lockable: true },
      ...{ scopes: SettingScope.options, timing: 'new_sessions_and_turns' },
    },
  ),
  described(
    `Default reasoning effort for ${name}`,
    'How much the model thinks when a session chooses nothing. Ignored by models without this effort.',
    {
      ...{ type: 'choice', harness, options: ReasoningEffort.options, nullable: true, default: null },
      ...{ lockable: true, scopes: SettingScope.options, timing: 'new_sessions_and_turns' },
    },
  ),
  described(
    `Allowed models for ${name}`,
    'The models that sessions may choose. Empty: all of them. A default that is not among them does not count.',
    {
      ...{ type: 'list', unit: 'models', harness, default: [], narrows: true },
      ...{ scopes: TO_USER, timing: 'new_sessions_and_turns' },
    },
  ),
];
const fakeModels = modelSettings('fake', 'the fake harness');
const claudeModels = modelSettings('claude-code', 'Claude Code');
const codexModels = modelSettings('codex', 'Codex');
const antigravityModels = modelSettings('antigravity', 'Antigravity');

/** Some of the list prices that the platform ships. */
const DEMO_PRICES: Record<string, ModelPrice> = {
  'claude-opus-5-6': { input: 4_000_000, cacheRead: 200_000, cacheWrite: 5_000_000, output: 20_000_000 },
  'claude-sonnet-5-6': { input: 2_000_000, cacheRead: 100_000, cacheWrite: 2_500_000, output: 10_000_000 },
  'gpt-6-sol': { input: 2_000_000, cacheRead: 200_000, cacheWrite: 2_500_000, output: 10_000_000 },
};

/** The registry of `packages/domain`, which this app may not import. The API sends it with the values. */
const REGISTRY: Record<SettingKey, Described> = {
  'session.idleTimeoutSeconds': described(
    'Idle timeout',
    'How long a machine stays up without work before it is paused, or destroyed.',
    { ...limit, unit: 'seconds', default: 900, scopes: SettingScope.options, timing: 'new_sessions' },
  ),
  'session.maxLifetimeSeconds': described(
    'Maximum lifetime',
    'How long a machine may exist, even while it works. It is destroyed at the end.',
    { ...limit, unit: 'seconds', default: 604_800, scopes: SettingScope.options, timing: 'new_sessions' },
  ),
  'session.approvalTimeoutSeconds': described(
    'Approval timeout',
    'How long a tool call, of the harness or of a connector, waits for an answer before it is refused.',
    { ...limit, unit: 'seconds', default: 3_600, scopes: TO_USER, timing: 'new_sessions' },
  ),
  'session.permissionMode': described(
    'Permission mode',
    'Whether the agent uses the tools of its harness without asking (auto), asks before it does (ask), or only reads and proposes (plan), when a session chooses nothing. Locked, sessions cannot choose another one.',
    {
      ...{ type: 'choice', options: PermissionMode.options, default: 'auto', lockable: true },
      ...{ capKind: 'choices', scopes: SettingScope.options, timing: 'new_sessions_and_turns' },
    },
  ),
  'harness.enabled': described('Harnesses', 'The coding agents that sessions may use.', {
    type: 'list',
    options: ['claude-code', 'codex', 'antigravity', 'fake'],
    default: [],
    scopes: TO_PROJECT,
    narrows: true,
    timing: 'new_sessions_and_turns',
  }),
  'model.fake.default': fakeModels[0],
  'model.fake.effort': fakeModels[1],
  'model.fake.allowed': fakeModels[2],
  'model.claude-code.default': claudeModels[0],
  'model.claude-code.effort': claudeModels[1],
  'model.claude-code.allowed': claudeModels[2],
  'model.codex.default': codexModels[0],
  'model.codex.effort': codexModels[1],
  'model.codex.allowed': codexModels[2],
  'model.antigravity.default': antigravityModels[0],
  'model.antigravity.effort': antigravityModels[1],
  'model.antigravity.allowed': antigravityModels[2],
  'model.allowCustom': described(
    'Models that are not listed',
    'Whether sessions may name a model that this version of Yoke Plane does not list, for example a new one.',
    {
      type: 'boolean',
      default: true,
      narrows: true,
      scopes: TO_PROJECT,
      timing: 'new_sessions_and_turns',
    },
  ),
  'harness.allowStoredSubscriptions': described(
    'Stored subscription logins',
    'Whether people may store the login of a subscription and use it in sessions.',
    {
      type: 'boolean',
      default: false,
      scopes: TO_ORGANIZATION,
      narrows: true,
      timing: 'new_sessions_and_turns',
    },
  ),
  'provider.allowedProfileIds': described(
    'Provider profiles',
    'The provider profiles that new sessions may use. Empty: every enabled one.',
    {
      type: 'list',
      default: [],
      scopes: ['organization', 'project'],
      narrows: true,
      timing: 'new_sessions',
    },
  ),
  'provider.defaultProfileId': described(
    'Default provider profile',
    'Where a session runs that chooses no provider profile. Passed over when the profile cannot run the session.',
    {
      type: 'choice',
      nullable: true,
      default: null,
      scopes: ['organization', 'project'],
      timing: 'new_sessions',
    },
  ),
  'connector.defaultEffect': described(
    'Default for connector tools',
    'What happens to the tools of a connector without a rule. Used when a connector is added; locked, it cannot be changed there. Existing connectors keep theirs.',
    { ...effect, scopes: TO_ORGANIZATION, timing: 'next_action' },
  ),
  'skill.allowPersonal': described(
    'Personal skills',
    'Whether members may add skills of their own and use them in sessions. Turned off, no turn gets one.',
    { ...access, scopes: TO_ORGANIZATION },
  ),
  'skill.allowedSources': described(
    'Where skills come from',
    'Whether skills may be written here, uploaded, or imported from a repository. Skills that exist already stay as they are.',
    {
      ...access,
      ...{ type: 'list', options: ['written', 'upload', 'git'], default: ['written', 'upload', 'git'] },
      scopes: TO_ORGANIZATION,
    },
  ),
  'skill.maxBytes': described(
    'Largest skill',
    'How large the instructions and all files of one skill may be together.',
    { ...limit, unit: 'bytes', default: 1024 * 1024, scopes: TO_ORGANIZATION, timing: 'next_action' },
  ),
  'plugin.enabled': described(
    'Plugins',
    'Whether sessions may have plugins. Turned off, no turn gets one, and nobody can add any. Those that exist are kept.',
    { ...access, scopes: TO_PROJECT },
  ),
  'plugin.allowPersonal': described(
    'Personal plugins',
    'Whether members may add plugins of their own and use them in sessions. Turned off, only administrators add plugins.',
    { ...access, scopes: TO_ORGANIZATION },
  ),
  'plugin.allowHooks': described(
    'Hooks of plugins',
    'Whether the hooks of plugins run on the machines of sessions. They run commands at certain moments, and nobody is asked.',
    { ...access, scopes: TO_PROJECT },
  ),
  'plugin.allowServers': described(
    'MCP servers of plugins',
    'Whether sessions get the MCP servers of plugins. The rules for tools apply to what they offer. Turned off, nobody can add a plugin that needs one, or give it to a session.',
    { ...access, scopes: TO_PROJECT },
  ),
  'harness.machineServers': described(
    'MCP servers added on the machine',
    'Whether the agent also uses MCP servers that somebody added to its own program on the machine of a session, for example with “claude mcp add” in a terminal. They follow the permission mode, like the other tools of the harness, and do not pass the connector gateway.',
    { ...access, scopes: TO_PROJECT },
  ),
  'harness.repositoryServers': described(
    'MCP servers of repositories',
    'What happens to MCP servers that a file of a repository names, such as .mcp.json. They can start programs on the machine: they are ignored, offered in the session until its owner enables them, or used without asking.',
    {
      ...{ type: 'choice', options: RepositoryServers.options, default: 'offer', lockable: true },
      timing: 'next_action',
      scopes: TO_PROJECT,
    },
  ),
  'plugin.allowedSources': described(
    'Where plugins come from',
    'Whether plugins may be uploaded, or imported from a repository. Plugins that exist already stay as they are.',
    {
      ...access,
      ...{ type: 'list', options: ['upload', 'git'], default: ['upload', 'git'] },
      scopes: TO_ORGANIZATION,
    },
  ),
  'plugin.allowedOwners': described(
    'Owners of plugin repositories',
    'The users, organizations and groups whose repositories plugins may be imported from, for example github/acme or gitlab/group. Empty: all of them.',
    { ...access, type: 'list', unit: 'git_owners', default: [], scopes: TO_ORGANIZATION },
  ),
  'plugin.maxBytes': described('Largest plugin', 'How large all files of one plugin may be together.', {
    ...{ ...limit, unit: 'bytes', default: 8 * 1024 * 1024 },
    ...{ scopes: TO_ORGANIZATION, timing: 'next_action' },
  }),
  'connector.allowHarness': described(
    'Connectors that the harness connects to',
    'For MCP servers that only admit official clients, such as Claude Code. Each person signs in once. The platform then keeps an access that the server gave to the vendor’s program for that person, and gives it to this program in that person’s own sessions only. The agent there can read it, the calls do not pass the connector gateway, and the terms of the server may not allow it: check them before you turn this on.',
    { type: 'boolean', default: false, scopes: TO_ORGANIZATION, narrows: false, timing: 'next_action' },
  ),
  'connector.allowPersonal': described(
    'Personal connectors',
    'Whether members may add connectors of their own and use them in sessions.',
    { type: 'boolean', default: true, scopes: TO_ORGANIZATION, narrows: true, timing: 'next_action' },
  ),
  'connections.allowPersonal': described(
    'Personal connections',
    'Whether members may add connections of their own, which only their sessions get. Turned off, turns that need one fail.',
    { ...access, scopes: TO_ORGANIZATION },
  ),
  'connections.enabledKinds': described(
    'Kinds of connections',
    'What sessions may be connected to. Taken away, turns that need such a connection fail, and nothing new is given out for it.',
    {
      ...access,
      type: 'list',
      options: ConnectionKind.options,
      default: ConnectionKind.options,
      scopes: TO_PROJECT,
    },
  ),
  'connections.whenUnavailable': described(
    'When a connection does not work',
    'What happens to a turn whose connection cannot be used, for example because a sign-in expired: as each connection says (as_set), it always starts without it (continue), or it never does (refuse).',
    {
      ...{ type: 'choice', options: WhenUnavailable.options, default: 'as_set', lockable: true },
      ...{ scopes: TO_PROJECT, timing: 'next_action' },
    },
  ),
  'secrets.availability': described(
    'Where connections are available',
    'Whether the values of connections are on the whole machine of a session, with its terminal, SSH, editors and what runs in the background (machine), or only in what the agent runs during a turn (turn). Everybody who may use the machine can read what is there.',
    {
      ...{ type: 'choice', options: SecretAvailability.options, default: 'machine', lockable: true },
      ...{ scopes: TO_USER, capKind: 'choices', timing: 'next_action' },
    },
  ),
  'connections.maxCredentialSeconds': described(
    'Longest life of temporary credentials',
    'Keys of AWS and tokens of Vault that sessions get end after this at the latest. Keys that AWS gave out cannot be called back, so this is how long one works that was taken from a machine.',
    { ...limit, unit: 'seconds', default: 3_600, scopes: TO_PROJECT, timing: 'next_action' },
  ),
  'git.enabledHosts': described(
    'Git hosts',
    'Where sessions may have repositories from. Taken away, machines get no more credentials for a host at once.',
    {
      ...access,
      type: 'list',
      options: GitHostKind.options,
      default: GitHostKind.options,
      scopes: TO_PROJECT,
    },
  ),
  'git.allowPersonalTokens': described(
    'Personal access tokens',
    'Whether people may connect a git account by pasting a token of their own. Turned off, accounts connected like that stop at once.',
    { ...access, scopes: TO_ORGANIZATION },
  ),
  'git.allowPublicUrls': described(
    'Public repositories by address',
    'Whether sessions may clone a public repository without a git account.',
    { ...access, scopes: TO_PROJECT },
  ),
  'git.allowedOwners': described(
    'Owners of repositories',
    'The people and organizations whose repositories may be used, for example github/acme. Empty: all of them.',
    { ...access, type: 'list', unit: 'git_owners', default: [], scopes: TO_PROJECT },
  ),
  'git.repositoryAccess': described(
    'Repositories that a session reaches',
    'What git in a session may sign in to: the repositories that were chosen for it (selected), or every one that the git account of its owner reaches (account). The owners of repositories that are allowed count either way.',
    {
      ...gitWork,
      type: 'choice',
      options: RepositoryAccess.options,
      default: 'selected',
      capKind: 'choices',
    },
  ),
  'git.machineToken': described(
    'GITHUB_TOKEN on machines',
    'Whether sessions get GITHUB_TOKEN and GH_TOKEN from the GitHub connection of their owner, for gh, private packages and scripts. The token can do what the connection may do for that person, which can be more than the repositories of the session. It is left out where Repositories that a session reaches was set to selected, or where the owners of repositories are limited.',
    { ...access, scopes: TO_USER },
  ),
  'git.branchPerSession': described(
    'A branch for each session',
    'Whether a session with a git account works on a branch of its own, made when the repository is cloned. The product commits and pushes only there.',
    { ...gitWork, type: 'boolean', default: true, timing: 'new_sessions' },
  ),
  'git.branchPattern': described(
    'Names of branches',
    'What the branch of a session is called. {id} is a short id of the session, {title} its title in small letters.',
    { ...gitWork, type: 'text', default: 'yoke/{id}-{title}', timing: 'new_sessions' },
  ),
  'git.commitName': described(
    'Name in commits',
    'Whom commits of sessions are attributed to. Not set: the name of the git account.',
    { ...gitWork, type: 'text', nullable: true, default: null },
  ),
  'git.commitEmail': described(
    'Email address in commits',
    'The address in commits of sessions, which everybody who reads the repository sees. Not set: the address of the git account at the host that hides the real one.',
    { ...gitWork, type: 'text', nullable: true, default: null },
  ),
  'git.draftPullRequests': described(
    'Pull requests as drafts',
    'Whether a pull request starts as a draft unless the person says otherwise.',
    { ...gitWork, type: 'boolean', default: true },
  ),
  'tools.builtinEffect': described(
    'Built-in tools',
    'The most that a session may do with the tools of the harness itself, such as its shell. “Ask” makes the auto mode impossible, “Deny” turns them off in every mode.',
    { ...effect, default: 'allow', scopes: TO_USER, timing: 'new_sessions' },
  ),
  'quota.maxConcurrentSessionsPerUser': described(
    'Sessions at once, per person',
    'How many sessions of one person may have a machine at the same time. Paused ones count.',
    {
      ...limit,
      unit: 'sessions',
      nullable: true,
      default: null,
      scopes: TO_ORGANIZATION,
      timing: 'new_sessions_and_machines',
    },
  ),
  'quota.maxConcurrentSessionsPerOrganization': described(
    'Sessions at once, in total',
    'How many sessions may have a machine at the same time. Paused ones count.',
    {
      ...limit,
      unit: 'sessions',
      nullable: true,
      default: null,
      scopes: TO_ORGANIZATION,
      timing: 'new_sessions_and_machines',
    },
  ),
  'budget.monthlyMachineHours': described(
    'Machine hours per month',
    'Running hours of all machines in a calendar month (UTC). At the limit no machine starts or wakes up; those that run go on.',
    {
      ...limit,
      unit: 'hours',
      nullable: true,
      default: null,
      scopes: TO_ORGANIZATION,
      timing: 'new_sessions_and_machines',
    },
  ),
  'budget.monthlyCostMicros': described(
    'Cost per month, in total',
    'What turns with API keys may cost in a calendar month (UTC), everybody together. At the limit no such turn starts; those that run go on. Subscriptions cost nothing here.',
    { ...cost, scopes: TO_ORGANIZATION },
  ),
  'budget.monthlyCostMicrosPerProject': described(
    'Cost per month, per project',
    'What turns with API keys may cost in one project in a calendar month (UTC). Set for the organization, each project gets as much.',
    { ...cost, scopes: TO_PROJECT },
  ),
  'budget.monthlyCostMicrosPerUser': described(
    'Cost per month, per person',
    'What the turns of one person with API keys may cost in a calendar month (UTC), in all projects together. People can lower it for themselves.',
    { ...cost, scopes: ['platform', 'organization', 'user'], capKind: null, narrows: true },
  ),
  'access.terminalEnabled': described(
    'Web terminal',
    'Whether people may open a terminal in the machines of their sessions. Turned off, open ones end at once.',
    { ...access, scopes: TO_PROJECT },
  ),
  'access.portForwardingEnabled': described(
    'Port forwarding',
    'Whether people may connect to ports of the machines of their sessions, through the platform. Turned off, open connections end at once.',
    { ...access, scopes: TO_PROJECT },
  ),
  'access.allowedPorts': described(
    'Ports for forwarding',
    'The ports that may be connected to, for example 3000 or 8000-8999.',
    { ...access, type: 'list', unit: 'ports', default: ['1-65535'], scopes: TO_PROJECT },
  ),
  'access.publicPortsEnabled': described(
    'Public ports',
    'Whether people may share a port of a machine with everybody who has its address, without signing in. Turned off, such pages end at once.',
    { ...access, default: false, narrows: false, scopes: TO_PROJECT },
  ),
  'access.sshEnabled': described(
    'SSH and editors',
    'Whether people may reach the machines of their sessions with SSH and with an editor on their computer. Needs the web terminal to be allowed too. Turned off, open connections end at once.',
    { ...access, scopes: TO_PROJECT },
  ),
  'access.sshNamesEnabled': described(
    'One-time SSH names',
    'Whether Open in editor and the SSH command work without a key: they then use a name that lets in whoever has it, until it ends. Turned off, only SSH keys that people registered open a session, each person has to add one first, and names given out before stop working at once.',
    { ...access, scopes: TO_PROJECT },
  ),
  'access.maxGrantSeconds': described(
    'Longest access',
    'How long a terminal, a shared port or an SSH login may stay open before it has to be opened anew.',
    { ...limit, unit: 'seconds', default: 28_800, scopes: TO_PROJECT, timing: 'next_action' },
  ),
  'access.adminsMayOpen': described(
    'Access for admins',
    'Whether admins may open terminals and ports in the sessions of other people. They act there with the files and logins of that session.',
    { ...access, default: false, narrows: false, scopes: TO_ORGANIZATION },
  ),
  'access.terminalInputIsActivity': described(
    'Typing keeps a machine awake',
    'Whether input in a terminal counts as activity for the idle timeout. An open terminal without input never does.',
    { ...access, narrows: false, scopes: TO_PROJECT },
  ),
  'access.desktopEnabled': described(
    'Desktop',
    'Whether people may open the desktop of the machines of their sessions in the browser. Turned off, open ones end at once.',
    { ...access, scopes: TO_PROJECT },
  ),
  'access.desktopControl': described(
    'Use of the desktop',
    'Whether people use a desktop with their keyboard and pointer (drive), only watch until they take over (watch first), or never do more than watch (watch only).',
    {
      ...{ type: 'choice', options: ['watch_only', 'watch_first', 'drive'], default: 'drive' },
      ...{ lockable: true, capKind: 'choices', scopes: TO_PROJECT, timing: 'next_action' },
    },
  ),
  'access.desktopClipboard': described(
    'Clipboard of the desktop',
    'Whether copied text goes between a desktop and the computer of who uses it, both ways. Turned off, desktops that were opened with it end at once.',
    { ...access, scopes: TO_PROJECT },
  ),
  'access.agentBrowser': described(
    'Agents use the browser of the desktop',
    'Whether agents may use the browser on the desktop of their machine, with every site that somebody signed in to there. People keep it. It counts from the next message on.',
    { ...access, scopes: TO_PROJECT },
  ),
  'access.desktopWatching': described(
    'Others may watch the desktop',
    'Whether everybody who can read a session may also watch the desktop of its machine, without using it. They see what is on it, also in a browser that is signed in somewhere.',
    { ...access, default: false, narrows: false, scopes: TO_ORGANIZATION },
  ),
  'access.desktopIdleSeconds': described(
    'Unused desktop',
    'After this time without keyboard or pointer the connection to a desktop is closed. What runs on it goes on.',
    { ...limit, unit: 'seconds', default: 1_800, scopes: TO_PROJECT, timing: 'next_action' },
  ),
  'access.desktopIsActivity': described(
    'An open desktop keeps a machine awake',
    'Whether a machine counts as in use while its owner looks at its desktop. Closing it, or leaving it unused for too long, ends that. People who only watch the session of somebody else never keep it awake.',
    { ...access, narrows: false, scopes: TO_PROJECT },
  ),
  'api.tokensEnabled': described(
    'API tokens',
    'Whether API tokens work: for the public API and the MCP endpoint. Turned off, existing ones stop at once.',
    {
      type: 'boolean',
      default: true,
      scopes: ['platform', 'organization', 'user'],
      lockable: true,
      narrows: true,
      timing: 'next_action',
    },
  ),
  'api.maxTokenLifetimeDays': described(
    'Longest life of an API token',
    'New tokens expire after this many days at the latest. Existing ones keep their date.',
    { ...limit, unit: 'days', default: 365, scopes: TO_ORGANIZATION, timing: 'next_action' },
  ),
  'invitation.lifetimeDays': described(
    'Life of an invitation',
    'New invitations expire after this many days. Existing ones keep their date.',
    { ...limit, unit: 'days', default: 14, scopes: TO_ORGANIZATION, timing: 'next_action' },
  ),
  'restore.budgetChars': described(
    'Earlier conversation on a new machine',
    'How much of the conversation the agent gets back when a session continues on a new machine. The newest messages come first.',
    { ...limit, unit: 'characters', default: 100_000, scopes: TO_USER, timing: 'next_action' },
  ),
  'restore.summaryChars': described(
    'Summary of older conversation',
    'How much of that may go to a summary of the messages that do not fit, up to half of it. 0: no summary.',
    { ...limit, unit: 'characters', default: 8_000, scopes: TO_USER, timing: 'next_action' },
  ),
  'usage.liveLimits': described(
    'Live limits of subscriptions',
    'Whether the vendor is asked how much of a plan is used when somebody opens its limits, with the stored login of that person. Turned off, the numbers are those of the last turn.',
    { ...access, scopes: [...TO_ORGANIZATION, 'user'] },
  ),
  'usage.modelPrices': described(
    'Model prices',
    'What a million tokens cost, for turns whose harness does not say what they cost. Your own list replaces the one above it as a whole. Turns that already have a cost keep it.',
    {
      ...{ type: 'prices', unit: 'micros_per_million_tokens', lockable: true, default: DEMO_PRICES },
      ...{ scopes: TO_ORGANIZATION, timing: 'next_action' },
    },
  ),
  'chat.images.enabled': described(
    'Images in messages',
    'Whether people may send images to the agent. Images that were sent before can still be looked at.',
    { ...access, scopes: TO_USER },
  ),
  'chat.images.maxBytes': described('Largest image', 'How large one image of a message may be.', {
    ...{ ...limit, unit: 'bytes', minimum: 1024, maximum: 10 * 1024 * 1024 },
    ...{ default: 5 * 1024 * 1024, scopes: TO_USER, timing: 'next_action' },
  }),
  'chat.images.maxPerMessage': described('Images per message', 'How many images one message may have.', {
    ...{ ...limit, unit: 'images', minimum: 1, maximum: 20 },
    ...{ default: 6, scopes: TO_USER, timing: 'next_action' },
  }),
  'workspace.filesEnabled': described(
    'Files in the web app',
    'Whether people may look at the files and the history on the machines of their sessions in the web app. What the session produced can be looked at without it.',
    { ...access, scopes: TO_PROJECT },
  ),
  'workspace.maxViewBytes': described(
    'Largest file to look at',
    'How much of a file is shown. Of a longer one it is the beginning.',
    {
      ...{ ...limit, unit: 'bytes', minimum: 1024, maximum: 4 * 1024 * 1024 },
      ...{ default: 1024 * 1024, scopes: TO_PROJECT, timing: 'next_action' },
    },
  ),
  'workspace.maxDownloadBytes': described(
    'Largest file to download',
    'How large a file may be that somebody downloads from the machine of a session.',
    {
      ...{ ...limit, unit: 'bytes', minimum: 1024, maximum: 1024 * 1024 * 1024 },
      ...{ default: 100 * 1024 * 1024, scopes: TO_PROJECT, timing: 'next_action' },
    },
  ),
  'workspace.previewNetwork': described(
    'What a shown page may load',
    'HTML that an agent wrote is shown apart from the product. It may load pictures, fonts and styles from any site and scripts of public libraries (media), also send requests to any site (open), or load nothing from outside (closed). What a page loads can tell that site what is on the page.',
    {
      ...{ type: 'choice', options: ['closed', 'media', 'open'], default: 'media' },
      ...{ lockable: true, capKind: 'choices', scopes: TO_PROJECT, timing: 'next_action' },
    },
  ),
  'workspace.artifactsEnabled': described(
    'Artifacts',
    'Whether files that an agent hands over are copied from the machine and kept with the session. What was kept before stays.',
    { ...access, scopes: TO_PROJECT },
  ),
  'workspace.maxArtifactBytes': described(
    'Largest artifact',
    'How large one file may be that is kept with the session.',
    {
      ...{ ...limit, unit: 'bytes', minimum: 1024, maximum: 25 * 1024 * 1024 },
      ...{ default: 10 * 1024 * 1024, scopes: TO_PROJECT, timing: 'next_action' },
    },
  ),
  'workspace.maxArtifactBytesPerSession': described(
    'Artifacts of one session',
    'How much space the files may take that are kept with one session.',
    {
      ...{ ...limit, unit: 'bytes', minimum: 1024, maximum: 1024 * 1024 * 1024 },
      ...{ default: 100 * 1024 * 1024, scopes: TO_PROJECT, timing: 'next_action' },
    },
  ),
  'usage.hourlyRateMicros': described(
    'Hourly rates',
    'Your own estimate of what an hour costs, by provider profile. Only used in usage reports.',
    {
      type: 'rates',
      unit: 'micros_per_hour',
      default: {},
      scopes: ['organization'],
      timing: 'next_action',
    },
  ),
};

function describe(key: SettingKey): SettingDescriptor {
  const schema = SETTING_VALUES[key];
  const number = schema.type === 'nullable' ? schema.unwrap() : schema;
  const [minimum, maximum] = number.type === 'number' ? [number.minValue, number.maxValue] : [null, null];
  return { key, schemaVersion: 1, minimum, maximum, ...REGISTRY[key] };
}

type Entries = Partial<Record<SettingKey, SettingEntry>>;
interface Layer {
  scope: SettingScope;
  entries: Entries;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Only a list of ids may be empty to mean everything. */
const boundOf = ({ options }: Described, value: unknown): SettingCap | undefined => {
  if (value === false) return false;
  return Array.isArray(value) && (value.length > 0 || options !== null) ? (value as string[]) : undefined;
};

function isWithin({ options }: Described, value: unknown, cap: SettingCap | undefined): boolean {
  if (cap === undefined) return true;
  if (cap === false) return value === false;
  if (typeof cap === 'number') return typeof value === 'number' && value <= cap;
  if (!Array.isArray(value)) return cap.includes(value as string);
  return (value.length > 0 || options !== null) && value.every((item) => cap.includes(item as string));
}

/** The rules of the API in short: a lock or a cap binds the scopes below. Enough to click through. */
function resolve(key: SettingKey, layers: readonly Layer[]): ResolvedSetting {
  const definition = REGISTRY[key];
  const { narrows } = definition;
  let value = definition.default;
  let source: SettingScope = 'platform';
  let cap = narrows ? boundOf(definition, value) : undefined;
  let cappedBy: SettingScope | undefined = cap === undefined ? undefined : 'platform';
  let lockedBy: SettingScope | undefined;
  for (const { scope, entries } of layers) {
    const entry = entries[key];
    if (!entry) continue;
    if (entry.value !== undefined && !lockedBy) {
      value = entry.value;
      source = scope;
      if (narrows) {
        cap = boundOf(definition, value);
        cappedBy = cap === undefined ? undefined : scope;
      }
    }
    if (entry.cap !== undefined) {
      cap = entry.cap;
      cappedBy = scope;
    }
    if (entry.locked) lockedBy ??= scope;
  }
  const capped = !narrows && !isWithin(definition, value, cap);
  if (capped) {
    value = Array.isArray(cap) ? cap[0] : cap;
    source = cappedBy ?? source;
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

const HARNESSES = ['claude-code', 'codex', 'fake'];
const PROFILE_HOURS = { teamEu: demoId('010', 1), local: demoId('010', 3) };

interface Place {
  scope: SettingScope;
  /** The key of the layer it is stored in. */
  layer: string;
  scopeId: string | null;
}
type Stored = SettingsHistoryEntry & { layer: string };

const entry = (value: unknown, more: Partial<SettingEntry> = {}): SettingEntry => ({
  value,
  locked: false,
  ...more,
});

const json = (body: unknown, status = 200) => Response.json(body, { status });
const page = (items: unknown[]) => json({ items, nextCursor: null });
const failure = (status: number, code: string, message: string) => json({ error: { code, message } }, status);
const gone = () => new Response(null, { status: 204 });

export const demoMembers = (now: number): Member[] => {
  const at = timestamps(now);
  const member = (
    number: number,
    [displayName, email]: [string, string],
    role: Role,
    joinedMs: number,
    activeMs: number | null,
  ): Member => ({
    user: { id: demoId('001', number), email, displayName },
    role,
    joinedAt: at(joinedMs),
    lastActiveAt: activeMs === null ? null : at(activeMs),
  });
  return [
    member(1, ['Ada Lovelace', 'ada@example.test'], 'admin', -90 * DAY, -10_000),
    member(2, ['Grace Hopper', 'grace@example.test'], 'member', -60 * DAY, -5 * HOUR),
    member(3, ['Katherine Johnson', 'katherine@example.test'], 'owner', -120 * DAY, -2 * DAY),
    member(4, ['Alan Turing', 'alan@example.test'], 'viewer', -6 * DAY, null),
  ];
};

export const demoInvitations = (now: number): Invitation[] => {
  const at = timestamps(now);
  const invitation = (
    number: number,
    email: string,
    status: Invitation['status'],
    createdMs: number,
    role: Role = 'member',
  ): Invitation => ({
    id: demoId('013', number),
    email,
    role,
    status,
    invitedBy: personOf(USER_ID),
    createdAt: at(createdMs),
    expiresAt: at(createdMs + 14 * DAY),
  });
  return [
    invitation(1, 'margaret@example.test', 'pending', -2 * DAY),
    invitation(2, 'dennis@example.test', 'expired', -20 * DAY, 'admin'),
    invitation(3, 'barbara@example.test', 'revoked', -25 * DAY),
    invitation(4, 'grace@example.test', 'accepted', -61 * DAY),
  ];
};

const row = (
  key: string,
  label: string,
  [running, paused, machines, turns]: [number, number, number, number],
  estimatedCostMicros: number | null,
): UsageRow => ({
  key,
  label,
  runningSeconds: running * 3_600,
  pausedSeconds: paused * 3_600,
  machines,
  turns,
  estimatedCostMicros,
});

/** The sessions of the demo that hold a machine. */
function demoBusySessions(now: number): UsageReport['busySessions'] {
  const busy = sessions(now).filter(
    ({ machine }) => machine !== null && !['destroying', 'destroyed', 'failed'].includes(machine.status),
  );
  return {
    organization: busy.length,
    caller: busy.filter(({ ownerUserId }) => ownerUserId === USER_ID).length,
  };
}

type Tokens = Omit<TokenUsageRow, 'key' | 'label'>;
/** Thousands of tokens, and dollars. */
const spent = (
  [turns, input, cached, output]: [number, number, number, number],
  {
    cost = 0,
    listPrice = 0,
    unpricedTurns = 0,
    partialTurns = 0,
  }: { cost?: number; listPrice?: number; unpricedTurns?: number; partialTurns?: number },
): Tokens => ({
  turns,
  inputTokens: input * 1_000,
  cacheReadTokens: cached * 1_000,
  cacheWriteTokens: 0,
  outputTokens: output * 1_000,
  reasoningTokens: 0,
  costMicros: Math.round(cost * 1_000_000),
  listPriceMicros: Math.round(listPrice * 1_000_000),
  unpricedTurns,
  partialTurns,
});
const tokensOf = (key: string | null, label: string | null, tokens: Tokens): TokenUsageRow => ({
  key,
  label,
  ...tokens,
});
const sumOf = (rows: readonly Tokens[]): Tokens =>
  rows.reduce<Tokens>(
    (sum, row) =>
      Object.fromEntries(
        (Object.keys(sum) as (keyof Tokens)[]).map((key) => [key, sum[key] + row[key]]),
      ) as Tokens,
    spent([0, 0, 0, 0], {}),
  );

/** The same turns, seen from each side. API keys and subscriptions are never added up. */
function demoTokens(now: number, { groupBy, owner, accountMode }: UsageQuery): UsageReport['tokens'] {
  const byKey: Partial<Record<UsageQuery['groupBy'], TokenUsageRow[]>> = {
    model: [
      tokensOf(
        'claude-opus-5-6',
        'claude-opus-5-6',
        spent([148, 5_210, 61_400, 912], { cost: 51.36, partialTurns: 2 }),
      ),
      tokensOf('claude-sonnet-5-6', 'claude-sonnet-5-6', spent([96, 3_120, 28_900, 604], { cost: 15.17 })),
      tokensOf('gpt-6-sol', 'gpt-6-sol', spent([41, 1_400, 9_800, 260], { cost: 7.36 })),
      tokensOf('gpt-7-preview', 'gpt-7-preview', spent([6, 210, 900, 31], { unpricedTurns: 6 })),
    ],
    user: [
      tokensOf(USER_ID, 'Ada Lovelace', spent([190, 6_300, 70_100, 1_190], { cost: 52.64, partialTurns: 2 })),
      tokensOf(
        COLLEAGUE_ID,
        'Grace Hopper',
        spent([101, 3_640, 30_900, 617], { cost: 21.25, unpricedTurns: 6 }),
      ),
    ],
  };
  const onPlan: Partial<Record<UsageQuery['groupBy'], TokenUsageRow[]>> = {
    model: [
      tokensOf(
        'claude-opus-5-6',
        'claude-opus-5-6',
        spent([204, 6_900, 88_200, 1_310], { listPrice: 71.44 }),
      ),
      tokensOf('claude-haiku-5-5', 'claude-haiku-5-5', spent([88, 420, 1_900, 61], { listPrice: 0.73 })),
    ],
  };
  const wanted = accountMode === 'subscription_stored' ? onPlan : byKey;
  const models = wanted.model ?? [];
  const names: Partial<Record<UsageQuery['groupBy'], [string, string]>> = {
    user: [USER_ID, 'Ada Lovelace'],
    project: [PROJECT_ID, 'Website'],
    profile: [PROFILE_HOURS.teamEu, 'team-eu'],
    harness: ['claude-code', 'claude-code'],
    account: [
      demoId('011', wanted === onPlan ? 1 : 2),
      wanted === onPlan ? 'My Claude plan' : 'Acme shared key',
    ],
  };
  const everything = sumOf(models);
  const [key, label] = names[groupBy] ?? ['', ''];
  const all = wanted[groupBy] ?? [tokensOf(key, label, everything)];
  const rows = owner === 'me' && groupBy === 'user' ? all.slice(0, 1) : all;
  const total = sumOf(rows);
  // Some days are busier than others, and nobody works on a Sunday.
  const today = new Date(now).getUTCDate();
  const month = new Date(now).toISOString().slice(0, 8);
  const weights = Array.from({ length: today }, (_, index) => {
    const date = `${month}${String(index + 1).padStart(2, '0')}`;
    return { date, weight: new Date(date).getUTCDay() === 0 ? 0 : 2 + ((index * 7) % 5) };
  });
  const weight = Math.max(
    1,
    weights.reduce((sum, item) => sum + item.weight, 0),
  );
  const days = weights.flatMap((item) =>
    rows.map((row) => ({
      date: item.date,
      key: row.key,
      tokens: Math.round((row.inputTokens * item.weight) / weight),
      costMicros: Math.round((row.costMicros * item.weight) / weight),
      listPriceMicros: Math.round((row.listPriceMicros * item.weight) / weight),
    })),
  );
  return { total, rows, days, unpricedModels: total.unpricedTurns > 0 ? ['gpt-7-preview'] : [] };
}

export function demoUsage(
  now: number,
  groupBy: UsageReport['groupBy'],
  owner: 'me' | 'all',
  accountMode?: UsageQuery['accountMode'],
): UsageReport {
  const ada = [212.5, 96.2, 41, 388] as [number, number, number, number];
  const grace = [118.3, 20, 17, 141] as [number, number, number, number];
  const all: Record<UsageReport['groupBy'], UsageRow[]> = {
    user: [
      row(USER_ID, 'Ada Lovelace', ada, 25_500_000),
      row(COLLEAGUE_ID, 'Grace Hopper', grace, 14_196_000),
    ],
    project: [
      row(PROJECT_ID, 'Website', [240.8, 101.1, 44, 402], 28_896_000),
      row(demoId('003', 2), 'Platform', [90, 15.1, 14, 127], 10_800_000),
    ],
    profile: [
      row(PROFILE_HOURS.teamEu, 'team-eu', [330.8, 116.2, 52, 501], 39_696_000),
      row(PROFILE_HOURS.local, 'Local', [0.02, 0, 6, 28], null),
    ],
    harness: [
      row('claude-code', 'claude-code', [201.4, 80.2, 33, 310], 24_168_000),
      row('codex', 'codex', [129.4, 36, 19, 191], 15_528_000),
      row('fake', 'fake', [0.02, 0, 6, 28], null),
    ],
    model: [],
    account: [],
  };
  const from = new Date(now);
  from.setUTCDate(1);
  from.setUTCHours(0, 0, 0, 0);
  return {
    from: from.toISOString(),
    to: new Date(now).toISOString(),
    groupBy,
    owner,
    rows: owner === 'all' ? all[groupBy] : all[groupBy].slice(0, 1),
    tokens: demoTokens(now, { groupBy, owner, accountMode }),
    budget: { monthlyMachineHours: 400, usedMachineHours: 330.8, exceeded: false },
    costBudgets: demoCostBudgets(now, owner),
    busySessions: demoBusySessions(now),
  };
}

/** Of what the demo spent with API keys, whatever the report is about. */
function demoCostBudgets(now: number, owner: 'me' | 'all'): UsageReport['costBudgets'] {
  const used = (by: 'user' | 'project') =>
    demoTokens(now, { groupBy: by, owner: 'all', accountMode: 'api_key' });
  const at = new Date(now);
  const resetsAt = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1)).toISOString();
  const { total } = used('project');
  const mine = used('user').rows.find(({ key }) => key === USER_ID) ?? total;
  const budget = (
    whose: Pick<CostBudget, 'scope' | 'id' | 'label'>,
    { costMicros: usedMicros, unpricedTurns }: Pick<TokenReport['total'], 'costMicros' | 'unpricedTurns'>,
    limitMicros: number,
  ): CostBudget => {
    const share = usedMicros / limitMicros;
    const level = share >= 1 ? 'exceeded' : share >= 0.8 ? 'warning' : 'ok';
    return { ...whose, limitMicros, usedMicros, unpricedTurns, level, resetsAt };
  };
  const own = budget({ scope: 'user', id: USER_ID, label: null }, mine, 75_000_000);
  if (owner === 'me') return [own];
  return [
    budget({ scope: 'organization', id: demoId('002', 1), label: null }, total, 100_000_000),
    budget({ scope: 'project', id: PROJECT_ID, label: 'Website' }, total, 80_000_000),
    own,
  ];
}

/** Settings, usage, members and invitations of the demo. Changes last until the page is reloaded. */
export function createDemoGovernance(now: number, me: Me) {
  const at = timestamps(now);
  const layers: Record<string, Entries> = {
    platform: {
      'harness.enabled': entry(HARNESSES),
      'harness.allowStoredSubscriptions': entry(true),
      'session.maxLifetimeSeconds': { locked: false, cap: 2_592_000 },
      'api.maxTokenLifetimeDays': entry(90, { locked: true }),
    },
    acme: {
      'session.maxLifetimeSeconds': entry(604_800, { cap: 604_800 }),
      'tools.builtinEffect': entry('ask', { cap: ['deny', 'ask'] }),
      'quota.maxConcurrentSessionsPerUser': entry(10),
      'quota.maxConcurrentSessionsPerOrganization': entry(20),
      'budget.monthlyMachineHours': entry(400),
      'budget.monthlyCostMicros': entry(100_000_000),
      'budget.monthlyCostMicrosPerProject': entry(80_000_000),
      'budget.monthlyCostMicrosPerUser': entry(75_000_000),
      'connector.allowHarness': entry(true),
      'connector.allowPersonal': entry(false),
      'usage.hourlyRateMicros': entry({ [PROFILE_HOURS.teamEu]: 120_000 }),
    },
    globex: {
      'quota.maxConcurrentSessionsPerUser': entry(2),
      'budget.monthlyMachineHours': entry(60),
    },
    [PROJECT_ID]: { 'session.idleTimeoutSeconds': entry(3_600) },
  };
  const change = (
    number: number,
    ms: number,
    actorUserId: string,
    changes: Stored['changes'],
    rollbackTo: string | null = null,
  ): Stored => ({
    id: demoId('014', number),
    at: at(ms),
    actorUserId,
    actor: personOf(actorUserId),
    scope: 'organization',
    scopeId: demoId('002', 1),
    rollbackTo,
    changes,
    layer: 'acme',
  });
  const history: Stored[] = [
    change(4, -3 * HOUR, USER_ID, [
      { key: 'budget.monthlyMachineHours', before: entry(300), after: entry(400) },
    ]),
    change(
      3,
      -DAY,
      USER_ID,
      [{ key: 'connector.defaultEffect', before: entry('allow', { locked: true }), after: null }],
      demoId('014', 1),
    ),
    change(2, -2 * DAY, COLLEAGUE_ID, [
      { key: 'connector.defaultEffect', before: null, after: entry('allow', { locked: true }) },
    ]),
    change(1, -9 * DAY, demoId('001', 9), [
      { key: 'quota.maxConcurrentSessionsPerUser', before: null, after: entry(10) },
      {
        key: 'session.maxLifetimeSeconds',
        before: null,
        after: entry(604_800, { cap: 604_800 }),
      },
    ]),
  ];
  let members = demoMembers(now);
  const invitations = demoInvitations(now);

  const layersOf = ({ scope, layer }: Place, org: string): Layer[] => {
    const all = [
      { scope: 'platform', layer: 'platform' },
      { scope: 'organization', layer: org },
      ...(scope === 'project' ? [{ scope, layer }] : []),
      ...(scope === 'user' ? [{ scope, layer }] : []),
    ] as { scope: SettingScope; layer: string }[];
    const rank = SettingScope.options.indexOf(scope);
    return all
      .filter((item) => SettingScope.options.indexOf(item.scope) <= rank)
      .map((item) => ({ scope: item.scope, entries: layers[item.layer] ?? {} }));
  };

  function placeOf(org: string, scope: EditableSettingScope | 'platform', scopeId?: string): Place {
    if (scope === 'platform') return { scope, layer: 'platform', scopeId: null };
    if (scope === 'project') return { scope, layer: scopeId ?? '', scopeId: scopeId ?? null };
    if (scope === 'user') return { scope, layer: `${org}/me`, scopeId: USER_ID };
    const id = me.organizations.find(({ slug }) => slug === org)?.id ?? null;
    return { scope, layer: org, scopeId: id };
  }

  const roleIn = (org: string) => me.organizations.find(({ slug }) => slug === org)?.role ?? 'viewer';
  const isAdmin = (org: string) => ['admin', 'owner'].includes(roleIn(org));

  function mayChange({ scope }: Place, org: string): boolean {
    if (scope === 'platform') return me.platformAdmin === true;
    return scope === 'user' ? roleIn(org) !== 'viewer' : isAdmin(org);
  }

  function view(place: Place, org: string): SettingsView {
    const here = layersOf(place, org);
    const above = here.filter(({ scope }) => scope !== place.scope);
    return {
      scope: place.scope,
      scopeId: place.scopeId,
      settings: Keys.options.map((key) => {
        const inherited = resolve(key, above);
        return {
          ...describe(key),
          effective: resolve(key, here),
          inherited,
          own: layers[place.layer]?.[key] ?? null,
          editable:
            mayChange(place, org) && REGISTRY[key].scopes.includes(place.scope) && !inherited.lockedBy,
        };
      }),
    };
  }

  /** What the scope would say, or why not. */
  function applied(place: Place, org: string, change: SettingChange): SettingEntry | null | SettingRejection {
    const { key, value, cap } = change;
    const above = resolve(
      key,
      layersOf(place, org).filter(({ scope }) => scope !== place.scope),
    );
    if (above.lockedBy) {
      return {
        key,
        reason: 'locked',
        message: `${key} is locked at ${above.lockedBy} scope`,
        causedBy: above.lockedBy,
      };
    }
    const bound = place.scope === 'platform' ? undefined : above.cap;
    const tooHigh = typeof cap === 'number' && typeof bound === 'number' && cap > bound;
    const tooWide = value !== undefined && !isWithin(REGISTRY[key], value, bound);
    if ((tooHigh || tooWide) && bound !== undefined && above.cappedBy) {
      return { key, reason: 'over_cap', message: 'too much', causedBy: above.cappedBy, cap: bound };
    }
    const before = layers[place.layer]?.[key];
    const nextValue = change.clear ? undefined : (value ?? (value === null ? null : before?.value));
    const nextCap = cap === undefined ? before?.cap : (cap ?? undefined);
    const next = {
      ...(nextValue !== undefined && { value: nextValue }),
      locked: change.locked ?? before?.locked ?? false,
      ...(nextCap !== undefined && { cap: nextCap }),
    };
    return next.value === undefined && !next.locked && next.cap === undefined ? null : next;
  }

  function preview(place: Place, org: string, changes: SettingChange[]): SettingsPreview {
    const outcomes = changes.map((item) => ({ key: item.key, entry: applied(place, org, item) }));
    const rejections = outcomes.flatMap(({ entry: outcome }) =>
      outcome && 'reason' in outcome ? [outcome] : [],
    );
    const here = layersOf(place, org);
    const after = here.map((layer) =>
      layer.scope === place.scope
        ? {
            ...layer,
            entries: {
              ...layer.entries,
              ...Object.fromEntries(outcomes.map(({ key, entry: next }) => [key, next ?? undefined])),
            },
          }
        : layer,
    );
    if (rejections.length > 0) return { valid: false, rejections, changes: [], affected: [] };
    const accepted = outcomes
      .filter(({ key, entry: next }) => !same(layers[place.layer]?.[key] ?? null, next))
      .map(({ key }) => ({ key, before: resolve(key, here), after: resolve(key, after) }));
    return {
      valid: true,
      rejections,
      changes: accepted.filter((item) => !same(item.before, item.after)),
      affected: accepted.map(({ key, after: next }) => {
        const overruled = (held: unknown) =>
          next.lockedBy ? !same(held, next.value) : !isWithin(REGISTRY[key], held, next.cap);
        const inProject = layers[PROJECT_ID]?.[key]?.value;
        const projects =
          place.scope === 'organization' && org === 'acme' && inProject !== undefined && overruled(inProject)
            ? 1
            : 0;
        const held =
          key === 'session.idleTimeoutSeconds'
            ? LIMITS.idleTimeoutSeconds
            : key === 'session.maxLifetimeSeconds'
              ? LIMITS.maxLifetimeSeconds
              : undefined;
        const openSessions = org === 'acme' && held !== undefined && overruled(held) ? 7 : 0;
        return { key, organizations: 0, projects, users: 0, openSessions };
      }),
    };
  }

  function store(place: Place, org: string, changes: SettingChange[], rollbackTo: string | null): Response {
    const { rejections } = preview(place, org, changes);
    if (rejections[0]) return failure(422, 'not_allowed_by_policy', rejections[0].message);
    const entries = (layers[place.layer] ??= {});
    const recorded = changes.map((item) => {
      const before = entries[item.key] ?? null;
      const after = applied(place, org, item) as SettingEntry | null;
      return { key: item.key, before, after };
    });
    layers[place.layer] = {
      ...entries,
      ...(Object.fromEntries(recorded.map(({ key, after }) => [key, after ?? undefined])) as Entries),
    };
    history.unshift({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      actorUserId: USER_ID,
      actor: personOf(USER_ID),
      scope: place.scope,
      scopeId: place.scopeId,
      rollbackTo,
      changes: recorded.filter(({ before, after }) => !same(before, after)),
      layer: place.layer,
    });
    return json(view(place, org));
  }

  /** The changes that put a scope back to how it was right after an entry of its history, or right before it. */
  function changesToRestore(place: Place, { entryId, to }: RollbackSettings): SettingChange[] {
    const own = history.filter(({ layer }) => layer === place.layer);
    const position = own.findIndex(({ id }) => id === entryId);
    const undone = own.slice(0, to === 'before' ? position + 1 : position);
    const changes = new Map<SettingKey, SettingChange>();
    // The oldest change since then knows what was there, so it is the last to be looked at.
    for (const { key, before } of undone.flatMap((item) => item.changes)) {
      changes.set(key, {
        key,
        ...(before?.value === undefined ? { clear: true as const } : { value: before.value }),
        locked: before?.locked ?? false,
        cap: before?.cap ?? null,
      });
    }
    return [...changes.values()];
  }

  function settings(
    method: string,
    org: string,
    action: string | undefined,
    query: URLSearchParams,
    body: unknown,
  ): Response {
    const onPlatform = org === 'platform';
    const projectId = query.get('projectId') ?? undefined;
    const readPlace = onPlatform
      ? placeOf(org, 'platform')
      : placeOf(org, projectId ? 'project' : query.get('userId') ? 'user' : 'organization', projectId);
    if (method === 'GET' && action === 'history') {
      const scope = onPlatform ? 'platform' : (query.get('scope') as EditableSettingScope);
      const { layer } = placeOf(org, scope, query.get('scopeId') ?? undefined);
      return page(history.filter((item) => item.layer === layer).map(({ layer: _, ...item }) => item));
    }
    if (method === 'GET') return json(view(readPlace, org));
    if (action === 'rollback' || action === 'rollback/preview') {
      const input = RollbackSettings.parse(body);
      const found = history.find(({ id }) => id === input.entryId);
      if (!found) return failure(404, 'not_found', 'There is no such change.');
      const place = { scope: found.scope, layer: found.layer, scopeId: found.scopeId };
      if (!mayChange(place, org))
        return failure(403, 'forbidden', 'your role does not allow settings.manage');
      const changes = changesToRestore(place, input);
      const outcome = preview(place, org, changes);
      if (action === 'rollback/preview') return json(outcome);
      return outcome.valid && outcome.affected.length === 0
        ? failure(409, 'conflict', 'the settings already are as they were then')
        : store(place, org, changes, input.entryId);
    }
    const input = onPlatform
      ? { scope: 'platform' as const, scopeId: undefined, ...UpdatePlatformSettings.parse(body) }
      : UpdateSettings.parse(body);
    const place = placeOf(org, input.scope, input.scopeId);
    if (!mayChange(place, org)) return failure(403, 'forbidden', 'your role does not allow settings.manage');
    return action === 'preview'
      ? json(preview(place, org, input.changes))
      : store(place, org, input.changes, null);
  }

  function invite(body: unknown): Response {
    const { email, role } = CreateInvitation.parse(body);
    if (members.some(({ user }) => user.email === email)) {
      return failure(409, 'conflict', 'somebody with this address is already a member');
    }
    if (invitations.some((item) => item.email === email && item.status === 'pending')) {
      return failure(409, 'conflict', 'somebody with this address is already invited');
    }
    const invitation: Invitation = {
      id: crypto.randomUUID(),
      email,
      role,
      status: 'pending',
      invitedBy: personOf(USER_ID),
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 14 * DAY).toISOString(),
    };
    invitations.unshift(invitation);
    return json(invitation, 201);
  }

  function memberRoute(method: string, org: string, userId: string | undefined, body: unknown): Response {
    if (method === 'GET') {
      const own = members.filter(({ user }) => user.id === USER_ID);
      return page(org === 'acme' ? members : own.map((item) => ({ ...item, role: roleIn(org) })));
    }
    const member = members.find(({ user }) => user.id === userId);
    if (!member) return failure(404, 'not_found', 'There is no such member.');
    if (member.role === 'owner') {
      return failure(403, 'forbidden', 'only an owner can make, change or remove an owner');
    }
    if (method === 'DELETE') {
      members = members.filter((item) => item !== member);
      return gone();
    }
    const changed = { ...member, ...UpdateMember.parse(body) };
    members = members.map((item) => (item === member ? changed : item));
    return json(changed);
  }

  return {
    /** Undefined for what is not about governance. `org` is `platform` for the whole platform. */
    route(method: string, url: URL, body: unknown): Response | undefined {
      const parts = url.pathname.replace('/api/v1/', '').split('/');
      const [org = '', resource, item, ...rest] = parts[0] === 'platform' ? parts : parts.slice(1);
      if (resource === 'settings') {
        return settings(method, org, item && [item, ...rest].join('/'), url.searchParams, body);
      }
      if (resource === 'members') return memberRoute(method, org, item, body);
      if (resource === 'usage') {
        const { groupBy, owner, accountMode } = UsageQuery.parse(Object.fromEntries(url.searchParams));
        const report = demoUsage(now, groupBy, owner, accountMode);
        if (org === 'acme') return json(report);
        const busySessions = { organization: 0, caller: 0 };
        const budget = { monthlyMachineHours: 60, usedMachineHours: 61.2, exceeded: true };
        const unused = { rows: [], tokens: { total: sumOf([]), rows: [], days: [], unpricedModels: [] } };
        return json({ ...report, busySessions, ...(org === 'globex' ? { budget } : unused) });
      }
      if (resource === 'invitations') {
        if (!isAdmin(org)) return failure(403, 'forbidden', 'your role does not allow member.manage');
        if (method === 'GET') return page(invitations);
        if (method === 'POST') return invite(body);
        const found = invitations.find(({ id }) => id === item);
        if (found) found.status = 'revoked';
        return found ? gone() : failure(404, 'not_found', 'There is no such invitation.');
      }
      return undefined;
    },
  };
}
