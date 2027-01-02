import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AuditEntry, ErrorEnvelope, Me, PostMessageAccepted, Session } from '@yoke/contracts';
import { type ComputeAdapter, computeAdapters } from '@yoke/compute-adapters';
import {
  createWebSession,
  databaseArtifactStore,
  databaseAttachmentStore,
  databasePluginStore,
  databaseSkillStore,
  newId,
} from '@yoke/db';
import {
  createMigratedDatabase,
  loadTenants,
  type MigratedDatabase,
  type TestTenant,
} from '@yoke/db/testing';
import type { Clock } from '@yoke/domain';
import type { VendorFetch } from '@yoke/harness-adapters';
import { createSecretStore, keyringFrom } from '@yoke/secrets';
import { testKey } from '@yoke/secrets/testing';
import { teardownStep } from '@yoke/testing/teardown';
import type { FastifyInstance } from 'fastify';
import { type ApiConfig, loadConfig } from '../config.ts';
import { type ApiDependencies, DEFAULT_TIMINGS, type Timings } from '../dependencies.ts';
import { loggerOptions } from '../http/logging.ts';
import { ProviderRegions } from '../provider-regions.ts';
import { buildServer } from '../server.ts';
import { TEST_CLIENT } from './idp.ts';

/** Starts at the real time, because the database has partitions only for the months around it. */
export class TestClock implements Clock {
  #time = Date.now();
  now(): Date {
    return new Date(this.#time);
  }
  advance(seconds: number): void {
    this.#time += seconds * 1000;
  }
}

export type Email =
  'admin@example.test' | 'member@example.test' | 'member2@example.test' | 'viewer@example.test';

export interface Answer<T> {
  status: number;
  body: T;
}

/**
 * A signed-in browser. Sends the cookie and the CSRF token as the web app does. Or, with `bearer`, a
 * program with an API token.
 */
export class TestBrowser {
  readonly cookie: string;
  readonly url: string;
  /** What says who this is. */
  readonly credentials: Record<string, string>;
  #csrf: string | undefined;

  constructor(url: string, cookie: string, bearer?: string) {
    this.url = url;
    this.cookie = cookie;
    this.credentials = bearer === undefined ? { cookie } : { authorization: `Bearer ${bearer}` };
  }

  /** What every request of it carries. */
  get headers(): Record<string, string> {
    return { ...this.credentials, ...(this.#csrf !== undefined && { 'x-csrf-token': this.#csrf }) };
  }

  /** Bytes are sent as they are, anything else as JSON. */
  fetch(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const isRaw = body instanceof Uint8Array;
    return fetch(`${this.url}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        ...this.headers,
        ...(body !== undefined && !isRaw && { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body !== undefined && { body: isRaw ? new Uint8Array(body) : JSON.stringify(body) }),
    });
  }

  async call<T = ErrorEnvelope>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<Answer<T>> {
    const response = await this.fetch(method, path, body, headers);
    const text = await response.text();
    return { status: response.status, body: (text === '' ? undefined : JSON.parse(text)) as T };
  }

  get = <T = ErrorEnvelope>(path: string) => this.call<T>('GET', path);
  /** A fresh idempotency key each time, unless one is given. */
  post = <T = ErrorEnvelope>(path: string, body?: unknown, key: string = randomUUID()) =>
    this.call<T>('POST', path, body, { 'idempotency-key': key });

  async loadCsrf(): Promise<this> {
    this.#csrf = (await this.get<Me>('/api/v1/me')).body.csrfToken;
    return this;
  }
}

export interface TestApi {
  app: FastifyInstance;
  url: string;
  db: MigratedDatabase;
  clock: TestClock;
  acme: TestTenant;
  globex: TestTenant;
  /** What its secrets are encrypted with. */
  secretsKey: string;
  /** Every route the api has, in the order of registration. */
  routes: { method: string; url: string }[];
  /** Every log line written so far. */
  logs: string[];
  browser: (email: Email) => Promise<TestBrowser>;
  /** A program that sends this API token. */
  program: (token: string) => TestBrowser;
  /** A session of `browser` in acme's default project. */
  createSession: (browser: TestBrowser, input?: object) => Promise<Session>;
  post: (browser: TestBrowser, sessionId: string, body: string) => Promise<PostMessageAccepted>;
  audit: () => Promise<Pick<AuditEntry, 'action' | 'outcome' | 'detail'>[]>;
  close: () => Promise<void>;
}

/** The whole api on a localhost port, with its own seeded database and a clock the test moves. */
export async function startTestApi(
  options: {
    env?: Partial<Record<keyof ApiConfig, string>>;
    timings?: Partial<Timings>;
    computeAdapterFor?: (kind: string) => ComputeAdapter;
    /** Stands in for the vendors of harnesses. By default none can be reached. */
    vendorFetch?: VendorFetch;
    /** Another process of the same installation: shares its database, clock and key. */
    replicaOf?: TestApi;
    /**
     * Starts what the api has to know the address of, and what needs this database itself. Returns more of
     * the environment.
     */
    prepare?: (shared: Pick<TestApi, 'db' | 'clock'>) => Promise<Partial<Record<keyof ApiConfig, string>>>;
  } = {},
): Promise<TestApi> {
  const { replicaOf } = options;
  const db = replicaOf?.db ?? (await createMigratedDatabase());
  const { acme, globex } = replicaOf ?? (await loadTenants(db.owner));
  const clock = replicaOf?.clock ?? new TestClock();
  const secretsKey = options.env?.YOKE_SECRETS_KEK ?? replicaOf?.secretsKey ?? testKey('test');
  const logs: string[] = [];
  const prepared = await options.prepare?.({ db, clock });
  const config = loadConfig({
    DATABASE_URL: db.appUrl,
    YOKE_ENV: 'development',
    YOKE_PUBLIC_URL: 'http://127.0.0.1:5173',
    YOKE_SESSION_SECRET: 'synthetic-session-secret-for-tests-only',
    // Nothing listens there. Tests that need a gateway start one and give its address.
    YOKE_GATEWAY_URL: 'http://127.0.0.1:9',
    OIDC_ISSUER: 'http://127.0.0.1:5556/dex',
    OIDC_CLIENT_ID: TEST_CLIENT.id,
    OIDC_CLIENT_SECRET: TEST_CLIENT.secret,
    ...options.env,
    ...prepared,
    YOKE_SECRETS_KEK: secretsKey,
  });
  const routes: TestApi['routes'] = [];
  const deps: ApiDependencies = {
    config,
    db: db.app,
    clock,
    secrets: createSecretStore({ keyring: keyringFrom(config), clock }),
    attachments: databaseAttachmentStore,
    artifacts: databaseArtifactStore,
    skills: databaseSkillStore,
    plugins: databasePluginStore,
    computeAdapterFor: options.computeAdapterFor ?? computeAdapters({}),
    // Tests measure nothing on the internet.
    providerRegions: new ProviderRegions(() => Promise.resolve(null)),
    vendorFetch: options.vendorFetch ?? (() => Promise.reject(new Error('tests reach no vendor'))),
    newId,
    logger: { ...loggerOptions('trace'), stream: { write: (line: string) => logs.push(line) } },
    // Polling is off by default, so tests show that notifications work.
    timings: { ...DEFAULT_TIMINGS, pollMs: 600_000, shutdownGraceMs: 200, ...options.timings },
  };
  const app = buildServer(deps, { onRoute: (route) => routes.push(route) });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const url = `http://127.0.0.1:${String((app.server.address() as AddressInfo).port)}`;

  const post = async (browser: TestBrowser, sessionId: string, body: string) => {
    const answer = await browser.post<PostMessageAccepted>(
      `/api/v1/orgs/acme/sessions/${sessionId}/messages`,
      { body },
    );
    if (answer.status !== 202) throw new Error(`message refused: ${JSON.stringify(answer)}`);
    return answer.body;
  };
  return {
    app,
    url,
    db,
    clock,
    acme,
    globex,
    secretsKey,
    routes,
    logs,
    browser: async (email) => {
      const { id } = await db.owner
        .selectFrom('users')
        .select('id')
        .where('email', '=', email)
        .executeTakeFirstOrThrow();
      const { token } = await createWebSession(db.app, {
        userId: id,
        activeOrganizationId: acme.organizationId,
        expiresAt: new Date(clock.now().getTime() + 30 * 24 * 3_600_000),
      });
      return new TestBrowser(url, `yoke_session=${token}`).loadCsrf();
    },
    program: (token) => new TestBrowser(url, '', token),
    createSession: async (browser, input = {}) => {
      const answer = await browser.post<Session>('/api/v1/orgs/acme/sessions', {
        projectId: acme.projectId,
        harness: 'fake',
        ...input,
      });
      if (answer.status !== 201) throw new Error(`session refused: ${JSON.stringify(answer)}`);
      return answer.body;
    },
    post,
    audit: () =>
      db.owner.selectFrom('audit_log').select(['action', 'outcome', 'detail']).orderBy('id').execute(),
    close: async () => {
      await teardownStep('closing the api', app.close());
      if (!replicaOf) await teardownStep('dropping the database', db.drop());
    },
  };
}

export async function until<T>(
  check: () => T | undefined | false | Promise<T | undefined | false>,
  what: string,
  limitMs = 10_000,
): Promise<T> {
  const deadline = performance.now() + limitMs;
  for (;;) {
    const value = await check();
    if (value !== undefined && value !== false) return value;
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}
