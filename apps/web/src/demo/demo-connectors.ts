import {
  CheckConnectorAddress,
  type ConnectorDetail,
  type ConnectorToolView,
  ConnectorView,
  CreateConnector,
  FinishConnectorHarnessSignIn,
  type HarnessKind,
  PutConnectorCredential,
  PutConnectorOAuth,
  PutConnectorToolRule,
  PutSessionConnectors,
  type SessionConnectorView,
  StartConnectorHarnessSignIn,
  type ToolEffect,
  UpdateConnector,
} from '@yoke/contracts';
import { demoId, SESSION_IDS, timestamps } from './demo-data.ts';
import { PLUGIN_IDS, pluginViews } from './demo-plugins.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const CONNECTOR_IDS = {
  github: demoId('012', 1),
  tracker: demoId('012', 2),
  wiki: demoId('012', 3),
  notes: demoId('012', 4),
  crm: demoId('012', 5),
  design: demoId('012', 6),
  calendar: demoId('012', 7),
  /** Of the plugin `delivery`. */
  board: demoId('012', 8),
  /** Of the harness, not of the gateway. */
  sketches: demoId('012', 9),
} as const;

type Tool = Pick<ConnectorToolView, 'name' | 'description' | 'annotations' | 'rules'>;
const tool = (
  name: string,
  description: string,
  { readOnly = false, rules = {} }: { readOnly?: boolean; rules?: Partial<Tool['rules']> } = {},
): Tool => ({
  name,
  description,
  annotations: readOnly ? { readOnlyHint: true } : null,
  rules: { connector: null, user: null, ...rules },
});

const STRICTNESS: Record<ToolEffect, number> = { allow: 0, ask: 1, deny: 2 };

/** The gateway's decision in short, enough for a page without a server. */
function decide({ policy }: Pick<ConnectorView, 'policy'>, { rules, annotations }: Tool) {
  const readOnly = annotations?.['readOnlyHint'] === true && policy.allowReadOnly;
  const locked = policy.locked || rules.connector?.locked === true;
  const effect = rules.connector?.effect ?? (readOnly ? 'allow' : policy.defaultEffect);
  const decidedBy = rules.connector ? 'connector' : readOnly ? 'read_only' : 'default';
  const { user } = rules;
  const applies = user !== null && user !== effect && (!locked || STRICTNESS[user] > STRICTNESS[effect]);
  return applies
    ? { effect: user, decidedBy: 'user' as const, locked }
    : { effect, decidedBy: decidedBy as ConnectorToolView['decidedBy'], locked };
}

/** Plan refuses what is not marked as read-only; the other modes change nothing. */
const inModes = (decision: ReturnType<typeof decide>, { annotations }: Tool) => {
  const { effect } = decision;
  const plan = annotations?.['readOnlyHint'] === true ? effect : 'deny';
  return { ...decision, modes: { plan, ask: effect, auto: effect } };
};

const withTools = (connector: ConnectorView, tools: Tool[]): ConnectorDetail => ({
  ...connector,
  discovery: { ...connector.discovery, toolCount: tools.length },
  tools: tools.map((item) => ({
    ...item,
    title: null,
    exposedName: `${connector.name}__${item.name}`,
    inputSchema: { type: 'object' },
    ...inModes(decide(connector, item), item),
  })),
});

export function connectorDetails(now: number): ConnectorDetail[] {
  const at = timestamps(now);
  const credential = (fingerprint: string, version: number, usedMs: number | null) => ({
    fingerprint,
    version,
    createdAt: at(-12 * DAY),
    rotatedAt: version > 1 ? at(-3 * DAY) : null,
    lastUsedAt: usedMs === null ? null : at(usedMs),
  });
  const connector = (
    view: Pick<ConnectorView, 'id' | 'name' | 'displayName' | 'url'> & Partial<ConnectorView>,
    tools: Tool[],
  ) =>
    withTools(
      {
        scope: 'organization',
        status: 'active',
        plugin: null,
        transport: 'http',
        command: null,
        args: [],
        environment: [],
        auth: 'bearer_token',
        headerName: null,
        credentialVariable: null,
        credentialMode: 'per_user',
        policy: { defaultEffect: 'ask', allowReadOnly: false, locked: false },
        credential: null,
        needsCredential: false,
        harnesses: null,
        manageable: true,
        createdAt: at(-12 * DAY),
        discovery: {
          toolCount: 0,
          hash: 'c0ffee00',
          refreshedAt: at(-35 * MINUTE),
          changedAt: at(-12 * DAY),
          changes: { added: [], removed: [], changed: [] },
          problem: null,
        },
        ...view,
      },
      tools,
    );
  return [
    connector(
      {
        id: CONNECTOR_IDS.github,
        name: 'github',
        displayName: 'GitHub',
        url: 'https://mcp.github.example.test/mcp',
        policy: { defaultEffect: 'ask', allowReadOnly: true, locked: false },
        credential: credential('6b1f90ad', 2, -3 * MINUTE),
        discovery: {
          toolCount: 0,
          hash: 'a11ce000',
          refreshedAt: at(-35 * MINUTE),
          changedAt: at(-35 * MINUTE),
          changes: {
            added: ['merge_pull_request'],
            removed: ['close_milestone'],
            changed: ['create_issue'],
          },
          problem: null,
        },
      },
      [
        tool('search_code', 'Searches the code of all repositories that you can read.', { readOnly: true }),
        tool('get_issue', 'Reads an issue with its comments.', { readOnly: true }),
        tool('create_issue', 'Opens an issue. Takes a title, a text and labels.'),
        tool('merge_pull_request', 'Merges a pull request into its base branch.', {
          rules: { connector: { effect: 'ask', locked: true } },
        }),
        tool('force_push', 'Overwrites a branch.', {
          rules: { connector: { effect: 'deny', locked: true } },
        }),
      ],
    ),
    connector(
      {
        id: CONNECTOR_IDS.tracker,
        name: 'tracker',
        displayName: 'Issue tracker',
        url: 'https://tracker.example.test/mcp',
        auth: 'static_header',
        headerName: 'X-Api-Key',
        needsCredential: true,
      },
      [
        tool('list_tasks', 'Lists the tasks of a project.', { readOnly: true }),
        tool('move_task', 'Moves a task to another column.'),
      ],
    ),
    connector(
      {
        id: CONNECTOR_IDS.wiki,
        name: 'wiki',
        displayName: 'Team wiki',
        url: 'https://wiki.example.test/mcp',
        credentialMode: 'shared',
        policy: { defaultEffect: 'ask', allowReadOnly: true, locked: true },
        credential: credential('e4470c19', 1, -2 * DAY),
      },
      [
        tool('search_pages', 'Finds pages by their text.', { readOnly: true }),
        tool('edit_page', 'Replaces the text of a page.'),
      ],
    ),
    connector(
      {
        id: CONNECTOR_IDS.notes,
        name: 'my-notes',
        displayName: 'My notes',
        url: 'https://notes.example.test/mcp',
        scope: 'personal',
        status: 'disabled',
        credential: credential('19d2a7f3', 1, null),
        discovery: {
          toolCount: 0,
          hash: null,
          refreshedAt: null,
          changedAt: null,
          changes: null,
          problem: 'the connector answered with status 502',
        },
      },
      [],
    ),
    connector(
      {
        id: CONNECTOR_IDS.crm,
        name: 'crm',
        displayName: 'Customer database',
        url: 'https://crm.example.test/mcp',
        auth: 'oauth',
        credentialMode: 'shared',
        credential: credential('77ab01c3', 4, -2 * DAY),
        needsCredential: true,
        oauth: {
          status: 'sign_in_again',
          issuer: 'https://login.crm.example.test',
          scopes: ['customers.read'],
          client: { clientId: 'yoke-acme-7f31', source: 'entered', hasSecret: true, callbackPort: null },
        },
      },
      [tool('search_customers', 'Finds customers by name.', { readOnly: true })],
    ),
    connector(
      {
        id: CONNECTOR_IDS.design,
        name: 'design',
        displayName: 'Design files',
        url: 'https://design.example.test/mcp',
        auth: 'oauth',
        credential: credential('c2d49e60', 3, -6 * MINUTE),
        oauth: {
          status: 'signed_in',
          issuer: 'https://design.example.test',
          scopes: [],
          client: { clientId: 'dyn-4b1f9c', source: 'registered', hasSecret: false, callbackPort: null },
        },
      },
      [tool('get_file', 'Reads a design file.', { readOnly: true })],
    ),
    connector(
      {
        id: CONNECTOR_IDS.calendar,
        name: 'calendar',
        displayName: 'Team calendar',
        url: 'https://calendar.example.test/mcp',
        auth: 'oauth',
        needsCredential: true,
        oauth: { status: 'signed_out', issuer: null, scopes: [], client: null },
      },
      [],
    ),
    connector(
      {
        id: CONNECTOR_IDS.sketches,
        name: 'sketches',
        displayName: 'Sketchbook',
        url: 'https://sketches.example.test/mcp',
        auth: 'oauth',
        harnesses: [
          {
            harness: 'claude-code',
            status: 'signed_in',
            signedInAt: at(-2 * DAY),
          },
        ],
      },
      [
        tool('list_boards', 'Lists the boards that you can open.', { readOnly: true }),
        tool('add_note', 'Puts a note on a board.'),
      ],
    ),
    connector(
      {
        id: CONNECTOR_IDS.board,
        name: 'delivery-board',
        displayName: 'Delivery board',
        url: 'https://board.example.test/mcp',
        plugin: { id: PLUGIN_IDS.delivery, name: 'delivery', server: 'board' },
        credential: credential('3fd1c09e', 1, -2 * DAY),
      },
      [
        tool('list_cards', 'Lists the cards of a board.', { readOnly: true }),
        tool('move_card', 'Moves a card to another column.'),
      ],
    ),
  ];
}

const signedOutOf = (harness: HarnessKind) => ({
  ...{ harness, status: 'signed_out' as const, signedInAt: null },
  ...(harness === 'codex' && { callbackPath: '/callback/eN395JHVbs57' }),
});

export const listConnectors = (details: ConnectorDetail[]) => ({
  items: details.map((connector) => ConnectorView.parse(connector)),
  nextCursor: null,
  offeredTransports: ['http', 'stdio'],
  offeredHarnesses: ['claude-code', 'codex'],
});

export const grantedOf = (connector: ConnectorView, grantedAt: string): SessionConnectorView => {
  const { id, name, displayName, scope, status, plugin, needsCredential } = connector;
  const harnesses = connector.harnesses?.map(({ harness }) => harness) ?? null;
  const requiredBy = plugin ? [plugin] : [];
  return { id, name, displayName, scope, status, plugin, requiredBy, harnesses, needsCredential, grantedAt };
};

const json = (body: unknown, status = 200) => Response.json(body, { status });
const refuse = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

/** What a server without an address in this demo offers, to have something to look at. */
const FOUND = [
  tool('search', 'Finds entries by their text.', { readOnly: true }),
  tool('create_entry', 'Adds an entry.'),
];

const pluginName = (id: string) => pluginViews(0).find((plugin) => plugin.id === id)?.name ?? 'plugin';

/** The part of the demo backend behind the connectors. Credentials go nowhere. */
export function createDemoConnectors(now: number) {
  let connectors = connectorDetails(now);
  const granted = new Map<string, string[]>([
    [SESSION_IDS.streaming, [CONNECTOR_IDS.github, CONNECTOR_IDS.wiki]],
    [SESSION_IDS.paused, [CONNECTOR_IDS.github, CONNECTOR_IDS.wiki]],
    [SESSION_IDS.approval, [CONNECTOR_IDS.github, CONNECTOR_IDS.wiki]],
  ]);

  const save = (next: ConnectorDetail) => {
    const saved = withTools(next, next.tools);
    connectors = [...connectors.filter(({ id }) => id !== saved.id), saved].sort((a, b) =>
      a.displayName.localeCompare(b.displayName),
    );
    return json(saved);
  };

  function create(body: unknown) {
    const input = CreateConnector.parse(body);
    if (connectors.some(({ name }) => name === input.name)) {
      return refuse(409, 'conflict', 'a connector with this name already exists');
    }
    const [template] = connectorDetails(Date.now());
    if (!template) return refuse(500, 'internal', 'The demo has no connectors.');
    const http = input.transport === 'http' ? input : null;
    const stdio = input.transport === 'stdio' ? input : null;
    save({
      ...template,
      ...input,
      id: crypto.randomUUID(),
      policy: input.policy ?? template.policy,
      plugin: http?.plugin ? { ...http.plugin, name: pluginName(http.plugin.id) } : null,
      url: http?.url ?? null,
      harnesses: http?.harnesses?.map(signedOutOf) ?? null,
      command: stdio?.command ?? null,
      args: stdio?.args ?? [],
      environment: Object.keys(stdio?.environment ?? {}),
      headerName: http?.headerName ?? null,
      credentialVariable: stdio?.credentialVariable ?? null,
      credential: null,
      needsCredential: input.auth !== 'none',
      oauth:
        input.auth === 'oauth' ? { status: 'signed_out', issuer: null, scopes: [], client: null } : undefined,
      discovery: {
        toolCount: 0,
        hash: null,
        refreshedAt: null,
        changedAt: null,
        changes: null,
        problem: null,
      },
      createdAt: new Date().toISOString(),
      tools: [],
    });
    return json(
      connectors.find(({ name }) => name === input.name),
      201,
    );
  }

  function change(connector: ConnectorDetail, method: string, action: string | undefined, body: unknown) {
    const at = new Date().toISOString();
    if (action === 'credential' && method === 'DELETE') {
      const oauth = connector.oauth && { ...connector.oauth, status: 'signed_out' as const };
      return save({ ...connector, credential: null, needsCredential: true, oauth });
    }
    if (action === 'credential') {
      PutConnectorCredential.parse(body);
      return save({
        ...connector,
        needsCredential: false,
        credential: {
          fingerprint: crypto.randomUUID().slice(0, 8),
          version: (connector.credential?.version ?? 0) + 1,
          createdAt: connector.credential?.createdAt ?? at,
          rotatedAt: connector.credential ? at : null,
          lastUsedAt: null,
        },
      });
    }
    if (action === 'oauth' && connector.oauth) {
      return method === 'PUT' ? putClient(connector, body) : startSignIn(connector, connector.oauth);
    }
    if (action === 'harness-sign-ins') return signInWithHarness(connector, method, body);
    if (action === 'harnesses') {
      const harnesses = (connector.harnesses ?? []).map(
        (view) => ({ ...view, status: 'signed_out', signedInAt: null }) as const,
      );
      return save({ ...connector, harnesses, needsCredential: true });
    }
    if (action === 'refresh') {
      const { tools, discovery } = connector;
      return save({
        ...withTools(connector, tools.length > 0 ? tools : FOUND),
        discovery: {
          ...discovery,
          refreshedAt: at,
          problem: null,
          changes: discovery.refreshedAt === null ? null : { added: [], removed: [], changed: [] },
        },
      });
    }
    if (action === 'tool-rules') {
      const { level, tool: name, effect, locked } = PutConnectorToolRule.parse(body);
      const rule = level === 'user' ? { user: effect } : { connector: effect && { effect, locked } };
      const tools = connector.tools.map((item) =>
        item.name === name ? { ...item, rules: { ...item.rules, ...rule } } : item,
      );
      return save({ ...connector, tools });
    }
    if (connector.plugin && (method === 'DELETE' || UpdateConnector.parse(body).status === 'disabled')) {
      return refuse(409, 'conflict', `the plugin "${connector.plugin.name}" needs the connector`);
    }
    if (method === 'DELETE') {
      connectors = connectors.filter(({ id }) => id !== connector.id);
      return new Response(null, { status: 204 });
    }
    const { displayName, status, credentialMode, policy } = UpdateConnector.parse(body);
    return save({
      ...connector,
      ...(displayName && { displayName }),
      ...(status && { status }),
      ...(credentialMode && { credentialMode }),
      ...(policy && { policy }),
    });
  }

  /** Any address that could be one is taken. */
  function signInWithHarness(connector: ConnectorDetail, method: string, body: unknown) {
    const start = StartConnectorHarnessSignIn.safeParse(body);
    if (start.success) {
      const address = new URL('/authorize?client_id=official', connector.url ?? 'https://mcp.example.test');
      return json({
        id: crypto.randomUUID(),
        authorizationUrl: address.href,
        expiresAt: new Date(Date.now() + 5 * MINUTE).toISOString(),
      });
    }
    if (method === 'DELETE') return new Response(null, { status: 204 });
    FinishConnectorHarnessSignIn.parse(body);
    const at = new Date().toISOString();
    return save({
      ...withTools(connector, connector.tools.length > 0 ? connector.tools : FOUND),
      needsCredential: false,
      harnesses: (connector.harnesses ?? []).map((view) => ({
        ...view,
        status: 'signed_in',
        signedInAt: at,
      })),
      discovery: { ...connector.discovery, refreshedAt: at, problem: null },
    });
  }

  function putClient(connector: ConnectorDetail, body: unknown) {
    const { client, scopes } = PutConnectorOAuth.parse(body);
    return save({
      ...connector,
      credential: null,
      needsCredential: true,
      harnesses: connector.harnesses?.map(({ harness }) => signedOutOf(harness)) ?? null,
      oauth: {
        status: 'signed_out',
        issuer: null,
        scopes,
        client: client && {
          clientId: client.clientId,
          source: 'entered',
          hasSecret: client.clientSecret !== undefined,
          callbackPort: client.callbackPort ?? null,
        },
      },
    });
  }

  /** A server with "client" in its address stands for those that register nobody. */
  function startSignIn(connector: ConnectorDetail, oauth: NonNullable<ConnectorDetail['oauth']>) {
    const server = new URL(connector.url ?? 'https://mcp.example.test');
    if (oauth.client === null && server.host.includes('client')) {
      return json(
        {
          error: {
            code: 'connector_sign_in_failed',
            message: 'the sign-in cannot start: the server registers no clients',
            details: { reason: 'client_required' },
          },
        },
        422,
      );
    }
    const client = oauth.client ?? {
      clientId: 'dyn-5e0a77',
      source: 'registered' as const,
      hasSecret: false,
      callbackPort: null,
    };
    save({ ...connector, oauth: { ...oauth, issuer: server.origin, client } });
    const address = new URL('/authorize', server);
    address.searchParams.set('client_id', client.clientId);
    address.searchParams.set('scope', oauth.scopes.join(' ') || 'mcp:read');
    address.searchParams.set('state', connector.id);
    return json({
      authorizationUrl: address.href,
      expiresAt: new Date(Date.now() + 10 * MINUTE).toISOString(),
    });
  }

  /** As if the person had signed in at the other server and allowed it. */
  function finishSignIn(address: string) {
    const connector = connectors.find(({ id }) => id === new URL(address).searchParams.get('state'));
    if (!connector?.oauth) return;
    const at = new Date().toISOString();
    save({
      ...connector,
      needsCredential: false,
      oauth: { ...connector.oauth, status: 'signed_in' },
      credential: {
        fingerprint: crypto.randomUUID().slice(0, 8),
        version: 1,
        createdAt: at,
        rotatedAt: null,
        lastUsedAt: null,
      },
    });
    const org = location.pathname.split('/')[2] ?? '';
    // The router follows the history of the page.
    history.pushState(null, '', `/o/${org}/settings/connectors/${connector.id}?signIn=success`);
  }

  /** `null` for a resource that is not about the catalogue. */
  function route(method: string, path: string[], body: unknown): Response | null {
    const [resource, id, action] = path;
    if (resource === 'connector-address-checks') {
      const { url } = CheckConnectorAddress.parse(body);
      return json({ kind: new URL(url).host.includes('client') ? 'own_application' : 'sign_in' });
    }
    if (resource !== 'connectors') return null;
    if (id === undefined) return method === 'GET' ? json(listConnectors(connectors)) : create(body);
    const connector = connectors.find((item) => item.id === id);
    if (!connector) return refuse(404, 'not_found', 'There is no such connector.');
    return method === 'GET' ? json(connector) : change(connector, method, action, body);
  }

  const grant = (sessionId: string, connectorIds: string[]) => {
    granted.set(sessionId, connectorIds);
  };
  function sessionRoute(
    sessionId: string,
    method: string,
    body: unknown,
    pluginIds: readonly string[],
  ): Response {
    if (method === 'PUT') grant(sessionId, PutSessionConnectors.parse(body).connectorIds);
    const ids = granted.get(sessionId) ?? [];
    const items = connectors.filter(({ id, plugin }) =>
      plugin ? pluginIds.includes(plugin.id) : ids.includes(id),
    );
    return json({
      items: items.map((connector) => grantedOf(connector, new Date(now).toISOString())),
      nextCursor: null,
    });
  }
  return { route, sessionRoute, grant, finishSignIn };
}
