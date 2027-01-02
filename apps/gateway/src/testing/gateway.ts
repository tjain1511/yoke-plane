import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ConnectorDetail, PermissionMode, Session, SessionEvent, TurnStart } from '@yoke/contracts';
import { type Machine, newId } from '@yoke/db';
import { createSecretStore, keyringFrom } from '@yoke/secrets';
import { testKey } from '@yoke/secrets/testing';
import { teardownStep } from '@yoke/testing/teardown';
import type { FastifyInstance } from 'fastify';
import { startTestApi, type TestApi, type TestBrowser } from '../../../api/src/testing/api.ts';
import { bootMachine, RawRuntime } from '../../../api/src/testing/runtime.ts';
import { type GatewayConfig, loadConfig } from '../config.ts';
import type { Timings } from '../dependencies.ts';
import { loggerOptions } from '../logging.ts';
import { buildServer } from '../server.ts';

export const ORG = '/api/v1/orgs/acme';

/** A turn as the machine's runtime received it, and the connection it came over. */
export interface RunningTurn {
  session: Session;
  machine: Machine;
  runtime: RawRuntime;
  start: TurnStart;
}

export interface TestGateway {
  api: TestApi;
  app: FastifyInstance;
  url: string;
  /** Every log line of the gateway so far. */
  logs: string[];
  /** Creates a connector through the api and expects that to work. */
  addConnector: (browser: TestBrowser, input: object) => Promise<ConnectorDetail>;
  setCredential: (browser: TestBrowser, connectorId: string, credential: string) => Promise<ConnectorDetail>;
  setRule: (browser: TestBrowser, connectorId: string, rule: object) => Promise<ConnectorDetail>;
  grant: (browser: TestBrowser, sessionId: string, connectorIds: string[]) => Promise<void>;
  /** A session with these connectors whose first turn is running on a machine of its own. It asks. */
  startTurn: (
    browser: TestBrowser,
    connectorIds: string[],
    mode?: PermissionMode,
    abilities?: Parameters<typeof RawRuntime.connect>[2],
  ) => Promise<RunningTurn>;
  events: (sessionId: string) => Promise<SessionEvent[]>;
  /** Another gateway over the same database, as a second replica. Returns its address. */
  startReplica: () => Promise<string>;
  close: () => Promise<void>;
}

/** The api and the gateway over one database, as in production, with one clock the test moves. */
export async function startTestGateway(
  options: {
    env?: Partial<Record<keyof GatewayConfig, string>>;
    timings?: Partial<Timings>;
    /** For the api. */
    apiEnv?: NonNullable<Parameters<typeof startTestApi>[0]>['env'];
    computeAdapterFor?: NonNullable<Parameters<typeof startTestApi>[0]>['computeAdapterFor'];
    /** The key-encryption key of both, for a test that opens what they sealed. */
    kek?: string;
  } = {},
): Promise<TestGateway> {
  const key = options.kek ?? testKey('test');
  const logs: string[] = [];
  const start = async ({ db, clock }: Pick<TestApi, 'db' | 'clock'>) => {
    const config = loadConfig({
      DATABASE_URL: db.appUrl,
      YOKE_ENV: 'development',
      YOKE_SECRETS_KEK: key,
      YOKE_CONNECTOR_CONNECT_TIMEOUT_SECONDS: '5',
      ...options.env,
    });
    const server = buildServer({
      config,
      db: db.app,
      clock,
      secrets: createSecretStore({ keyring: keyringFrom(config), clock }),
      newId,
      logger: { ...loggerOptions('trace'), stream: { write: (line: string) => logs.push(line) } },
      // Polling is off, so tests show that notifications work.
      timings: {
        pollMs: 600_000,
        progressMs: 50,
        streamCheckMs: 600_000,
        shutdownGraceMs: 200,
        ...options.timings,
      },
    });
    return { server, url: await server.listen({ host: '127.0.0.1', port: 0 }) };
  };
  // The api tells every turn where the gateway is, so the gateway is there first.
  let first: Awaited<ReturnType<typeof start>> | undefined;
  const api = await startTestApi({
    env: {
      YOKE_SECRETS_KEK: key,
      YOKE_PORTS_URL: 'http://ports.localhost:8080',
      ...options.apiEnv,
    },
    prepare: async (shared) => {
      first = await start(shared);
      return { YOKE_GATEWAY_URL: first.url };
    },
    ...(options.computeAdapterFor && { computeAdapterFor: options.computeAdapterFor }),
  });
  if (!first) throw new Error('the gateway was not started');
  const { server: app, url } = first;
  const replicas: FastifyInstance[] = [];

  const accepted = async <T>(browser: TestBrowser, method: string, path: string, body?: object) => {
    const answer = await browser.call<T>(method, `${ORG}${path}`, body, { 'idempotency-key': randomUUID() });
    if (answer.status >= 400) throw new Error(`${method} ${path} refused: ${JSON.stringify(answer)}`);
    return answer.body;
  };
  return {
    api,
    app,
    url,
    logs,
    addConnector: (browser, input) => accepted(browser, 'POST', '/connectors', input),
    setCredential: (browser, id, credential) =>
      accepted(browser, 'PUT', `/connectors/${id}/credential`, { credential }),
    setRule: (browser, id, rule) => accepted(browser, 'PUT', `/connectors/${id}/tool-rules`, rule),
    grant: async (browser, sessionId, connectorIds) => {
      await accepted(browser, 'PUT', `/sessions/${sessionId}/connectors`, { connectorIds });
    },
    startTurn: async (browser, connectorIds, permissionMode = 'ask', abilities = {}) => {
      const input = { firstMessage: 'hello', connectorIds, permissionMode };
      const session = await api.createSession(browser, input);
      const { machine, token } = await bootMachine(api, session.id);
      const runtime = await RawRuntime.connect(api, token, abilities);
      return { session, machine, runtime, start: await runtime.next('turn.start') };
    },
    events: async (sessionId) => {
      const rows = await api.db.owner
        .selectFrom('events')
        .select('payload')
        .where('session_id', '=', sessionId)
        .orderBy('seq')
        .execute();
      return rows.map(({ payload }) => payload);
    },
    startReplica: async () => {
      const replica = await start(api);
      replicas.push(replica.server);
      return replica.url;
    },
    close: async () => {
      const servers = Promise.all([app, ...replicas].map((server) => server.close()));
      await teardownStep('closing the gateway', servers);
      await api.close();
    },
  };
}

export const gatewayUrlOf = ({ start }: Pick<RunningTurn, 'start'>): string => {
  if (start.gatewayUrl === null) throw new Error('the turn has no gateway');
  return start.gatewayUrl;
};

/** What a harness would open: the SDK's client on the address the turn was given. */
export async function openClient(turn: Pick<RunningTurn, 'start'>): Promise<Client> {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(gatewayUrlOf(turn))));
  return client;
}

export const toolNames = async (client: Client): Promise<string[]> =>
  (await client.listTools()).tools.map(({ name }) => name);

/** The text of a result, with `ERROR ` in front when the call failed. */
export async function call(client: Client, name: string, args: object = { marker: 'm' }): Promise<string> {
  const result = (await client.callTool({ name, arguments: { ...args } })) as CallToolResult;
  const text = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
  return `${result.isError ? 'ERROR ' : ''}${text}`;
}
