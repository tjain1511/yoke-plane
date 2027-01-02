import {
  CreatePlugin,
  type FoundPlugins,
  type PluginContents,
  type PluginHookEvent,
  type PluginServerView,
  type PluginSupportByHarness,
  type PluginUpdate,
  type PluginView,
  PutSessionPlugins,
  RefreshPlugin,
  type SessionPluginView,
  UpdatePlugin,
} from '@yoke/contracts';
import { demoId, SESSION_IDS, timestamps, USER_ID } from './demo-data.ts';

const DAY = 24 * 60 * 60_000;
export const PLUGIN_IDS = { delivery: demoId('026', 1), notes: demoId('026', 2) } as const;

const BASIC: PluginHookEvent[] = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'];
const MORE: PluginHookEvent[] = [...BASIC, 'PreCompact', 'PostCompact', 'SubagentStart', 'SubagentStop'];
export const PLUGIN_SUPPORT: PluginSupportByHarness = {
  'claude-code': { agents: true, hookEvents: [...MORE, 'PostToolUseFailure'] },
  codex: { agents: true, hookEvents: MORE },
  antigravity: { agents: true, hookEvents: BASIC },
  fake: { agents: false, hookEvents: BASIC },
};

const EMPTY: PluginContents = {
  ...{ description: '', version: null, skills: [], commands: [], agents: [], hooks: [], servers: [] },
  ...{ remoteServers: [], scripts: [], notes: [], runs: null },
};
const DELIVERY: PluginContents = {
  ...{ ...EMPTY, description: 'How this team ships: plans, reviews and releases.', version: '2.1.0' },
  skills: [
    { name: 'write-a-plan', description: 'Use before a change that touches more than one part.' },
    { name: 'review-a-change', description: 'Use when asked for a review.' },
  ],
  commands: [
    { name: 'ship', description: 'Checks, commits and describes the change.', argumentHint: '[ticket]' },
    { name: 'plan', description: 'Writes a plan and waits for an answer.', argumentHint: '<what to build>' },
  ],
  agents: [{ name: 'critic', description: 'Looks for faults in a plan.' }],
  hooks: [
    {
      ...{ event: 'SessionStart', matcher: 'startup|compact', args: null, async: false, timeoutSeconds: 600 },
      command: '"${CLAUDE_PLUGIN_ROOT}/hooks/start.sh"',
    },
    {
      ...{ event: 'PostToolUseFailure', matcher: 'Bash', args: null, async: true, timeoutSeconds: 60 },
      command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/note-failure.mjs"',
    },
  ],
  servers: [
    {
      ...{ name: 'tickets', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs'] },
      ...{ env: { TICKETS_TOKEN: '${TICKETS_TOKEN}' }, needs: ['TICKETS_TOKEN'] },
    },
  ],
  remoteServers: [
    { name: 'board', url: 'https://board.example.test/mcp', headers: [] },
    { name: 'metrics', url: 'https://metrics.example.test/mcp', headers: ['X-Metrics-Key'] },
  ],
  scripts: ['hooks/note-failure.mjs', 'hooks/start.sh', 'server.mjs'].map((path) => ({ path, digest: 'a' })),
  notes: ['Themes: sessions do not take them.'],
  runs: 'a'.repeat(64),
};
const NOTES: PluginContents = {
  ...{ ...EMPTY, description: 'Keeps notes in one form.' },
  skills: [{ name: 'take-notes', description: 'Use when asked to write something down.' }],
};
/** The board has its connector. For the other address somebody deleted the one that was used. */
const DELIVERY_SERVERS: PluginServerView[] = [
  {
    ...{ name: 'tickets', place: 'machine', url: null, connector: null, variables: ['TICKETS_TOKEN'] },
    ...{ state: 'needs_variables', reason: 'it needs values for TICKETS_TOKEN' },
  },
  {
    ...{ name: 'board', place: 'connector', url: 'https://board.example.test/mcp', variables: [] },
    connector: {
      ...{ id: demoId('012', 8), name: 'delivery-board', displayName: 'Delivery board', own: true },
    },
    ...{ state: 'ready', reason: null },
  },
  {
    ...{ name: 'metrics', place: 'connector', url: 'https://metrics.example.test/mcp', variables: [] },
    ...{ connector: null, state: 'missing', reason: 'there is no connector for its address' },
  },
];
/** In a session, whose project has the variable. */
const inSession = (servers: readonly PluginServerView[]): PluginServerView[] =>
  servers.map((server) =>
    server.place === 'machine' ? { ...server, variables: [], state: 'ready', reason: null } : server,
  );
const START = '#!/bin/sh\necho "Follow the plan of the team."\n';

export function pluginViews(now: number): PluginView[] {
  const at = timestamps(now);
  const common: Pick<PluginView, 'projectId' | 'status' | 'manageable' | 'createdAt' | 'updatedAt'> = {
    ...{ projectId: null, status: 'active', manageable: true },
    ...{ createdAt: at(-9 * DAY), updatedAt: at(-1 * DAY) },
  };
  return [
    {
      ...{ ...common, id: PLUGIN_IDS.delivery, name: 'delivery', scope: 'organization', onByDefault: true },
      ...{ version: 2, contents: DELIVERY, servers: DELIVERY_SERVERS, fileCount: 14, bytes: 48_200 },
      origin: {
        ...{ kind: 'git', host: 'github', fullName: 'acme/delivery', path: '', ref: null },
        ...{ url: 'https://github.com/acme/delivery', commit: '7be21f04'.repeat(5), authenticated: true },
      },
    },
    {
      ...{ ...common, id: PLUGIN_IDS.notes, name: 'notes', scope: 'personal', onByDefault: false },
      ...{ version: 1, contents: NOTES, servers: [], fileCount: 2, bytes: 1_900, origin: { kind: 'upload' } },
    },
  ];
}
export const listPlugins = (plugins: readonly PluginView[]) => ({
  ...{ items: plugins, nextCursor: null, harnesses: PLUGIN_SUPPORT },
});

const found = (name: string, contents: PluginContents | null) => ({
  ...{ path: `plugins/${name}`, name, description: contents?.description ?? '', contents },
  ...{ elsewhere: null, fileCount: 14, bytes: 48_200, problem: null },
});
/** What a repository or an upload of the demo has: a marketplace. */
const FOUND: FoundPlugins = {
  commit: '7be21f04'.repeat(5),
  items: [
    found('delivery', DELIVERY),
    found('notes', NOTES),
    {
      ...{ ...found('charts', null), path: '', description: 'Draws charts.' },
      elsewhere: { host: 'github', url: 'https://github.com/acme/charts', path: '' },
    },
    { ...found('empty', null), problem: 'It has nothing that a session can use.' },
  ],
  truncated: false,
  harnesses: PLUGIN_SUPPORT,
};
const NOTHING = { added: [], changed: [], removed: [] };
const UPDATE: PluginUpdate = {
  ...{ commit: '9d03ac51'.repeat(5), changed: true, servers: NOTHING, remoteServers: NOTHING },
  contents: { ...DELIVERY, version: '2.2.0', runs: 'b'.repeat(64) },
  hooks: { ...NOTHING, added: ['Stop: "${CLAUDE_PLUGIN_ROOT}/hooks/check.sh"'] },
  scripts: { ...NOTHING, added: ['hooks/check.sh'], changed: ['hooks/start.sh'] },
  parts: { ...NOTHING, changed: ['command ship'] },
};

const json = (body: unknown, status = 200) => Response.json(body, { status });
const refuse = (status: number, code: string, message: string) =>
  json({ error: { code, message, details: {} } }, status);

/** Plugins of the demo. Changes last until the page is reloaded. */
export function createDemoPlugins(now: number) {
  let plugins = pluginViews(now);
  const granted = new Map<string, string[]>([
    [SESSION_IDS.streaming, [PLUGIN_IDS.delivery]],
    [SESSION_IDS.approval, [PLUGIN_IDS.delivery]],
  ]);
  const save = (plugin: PluginView, status = 200) => {
    plugins = [...plugins.filter(({ id }) => id !== plugin.id), plugin].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    return json(plugin, status);
  };

  function create(body: unknown) {
    const input = CreatePlugin.parse(body);
    const { name, scope, projectId = null, onByDefault } = input;
    if (plugins.some((plugin) => plugin.name === name && plugin.scope === scope)) {
      return refuse(409, 'conflict', 'a plugin with this name already exists');
    }
    const path = input.from === 'git' ? input.source.path : input.path;
    const contents = FOUND.items.find((item) => item.path === path)?.contents ?? DELIVERY;
    const [template] = pluginViews(Date.now());
    if (!template) return refuse(500, 'internal', 'The demo has no plugins.');
    return save(
      {
        ...{ ...template, id: crypto.randomUUID(), name, scope, projectId, onByDefault, contents },
        servers: contents === DELIVERY ? DELIVERY_SERVERS : [],
        ...{ version: 1, ...(input.from === 'upload' && { origin: { kind: 'upload' } }) },
      },
      201,
    );
  }

  function one(plugin: PluginView, method: string, action: string | undefined, body: unknown) {
    if (action === 'versions') {
      const { origin, fileCount, bytes, createdAt } = plugin;
      const items = Array.from({ length: plugin.version }, (_, index) => ({
        ...{ version: plugin.version - index, origin, fileCount, bytes, createdAt },
        createdBy: { id: USER_ID, email: 'ada@example.test', displayName: 'Ada' },
      }));
      return json({ items, nextCursor: null });
    }
    if (action === 'file') return json({ path: '', bytes: START.length, text: START, truncated: false });
    if (action === 'look') {
      return json({ ...UPDATE, changed: plugin.contents.runs !== UPDATE.contents.runs });
    }
    if (action === 'refresh') {
      if (RefreshPlugin.parse(body).acknowledge !== UPDATE.contents.runs) {
        return refuse(409, 'conflict', 'other things would run than those that were agreed to');
      }
      return save({ ...plugin, contents: UPDATE.contents, version: plugin.version + 1 });
    }
    if (method === 'GET') return json(plugin);
    if (method === 'DELETE') {
      plugins = plugins.filter(({ id }) => id !== plugin.id);
      return new Response(null, { status: 204 });
    }
    const { status = plugin.status, onByDefault = plugin.onByDefault } = UpdatePlugin.parse(body);
    return save({ ...plugin, status, onByDefault });
  }

  /** `null` for a resource that is not about plugins. */
  function route(method: string, path: readonly string[], body: unknown): Response | null {
    const [resource, id, action] = path;
    if (resource !== 'plugins') return null;
    if (id === undefined) return method === 'GET' ? json(listPlugins(plugins)) : create(body);
    if (method === 'POST' && (id === 'look' || id === 'read')) {
      return json(id === 'read' ? { ...FOUND, commit: null } : FOUND);
    }
    const plugin = plugins.find((item) => item.id === id);
    return plugin ? one(plugin, method, action, body) : refuse(404, 'not_found', 'There is no such plugin.');
  }

  /** Those that are on by default when nobody chose. */
  const grant = (sessionId: string, pluginIds: string[] | undefined) => {
    const byDefault = plugins.filter((plugin) => plugin.onByDefault && plugin.status === 'active');
    granted.set(sessionId, pluginIds ?? byDefault.map(({ id }) => id));
  };
  function sessionRoute(sessionId: string, method: string, body: unknown): Response {
    if (method === 'PUT') grant(sessionId, PutSessionPlugins.parse(body).pluginIds);
    const ids = granted.get(sessionId) ?? [];
    const items = plugins
      .filter(({ id }) => ids.includes(id))
      .map(({ id, name, scope, status, version, contents, servers, createdAt }): SessionPluginView => ({
        ...{ id, name, scope, status, version, contents, grantedAt: createdAt, withoutConnectors: false },
        servers: inSession(servers),
      }));
    return json({ items, nextCursor: null });
  }
  const of = (sessionId: string): readonly string[] => granted.get(sessionId) ?? [];
  return { route, grant, sessionRoute, of };
}
