import {
  type AwsSignInView,
  CreateSecretBinding,
  CreateSecretSource,
  deliveredVariables,
  machineAddresses,
  type MachineNetworkView,
  PutSecretSourceConfiguration,
  PutSessionSecretBindings,
  type SecretBindingView,
  type SecretSourceConfig,
  type SecretSourceView,
  type SourceIdentity,
  UpdateSecretSource,
  usesIdentity,
} from '@yoke/contracts';
import { demoId, ME, SESSION_IDS, timestamps } from './demo-data.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const SOURCE_IDS = {
  deploy: demoId('020', 1),
  database: demoId('020', 2),
  reports: demoId('020', 3),
  registry: demoId('020', 4),
  cloud: demoId('020', 5),
  office: demoId('020', 6),
  own: demoId('020', 7),
  portal: demoId('020', 8),
} as const;
/** Set in the storage of the tab: the sign-in to AWS has ended, which the whole app then offers to do again. */
const AWS_ENDED_KEY = 'yoke-demo-aws-ended';
export const BINDING_IDS = {
  deploy: demoId('021', 1),
  database: demoId('021', 2),
  reports: demoId('021', 3),
  registry: demoId('021', 4),
  office: demoId('021', 5),
  own: demoId('021', 6),
  portal: demoId('021', 7),
} as const;

const CLOUD: SecretSourceConfig = {
  kind: 'aws_role',
  region: 'eu-west-1',
  roleArn: 'arn:aws:iam::123456789012:role/agents/staging',
  sessionName: 'yoke-{sessionId}',
  durationSeconds: 3600,
  auth: 'web_identity',
  audience: 'sts.amazonaws.com',
  sessionTags: true,
};
const OFFICE: SecretSourceConfig = {
  kind: 'vpn_wireguard',
  endpoint: 'vpn.example.test:51820',
  serverPublicKey: 'c2VydmVyLXB1YmxpYy1rZXktZm9yLWEtZGVtby0wMDA=',
  routes: ['10.20.0.0/16', '10.30.4.0/24'],
  firstAddress: '10.70.0.10',
  machines: 3,
  dnsServers: ['10.20.0.2'],
  dnsDomains: ['corp.example'],
};
const PORTAL: SecretSourceConfig = {
  kind: 'aws_sso',
  startUrl: 'https://example.awsapps.com/start',
  ssoRegion: 'eu-west-1',
  region: 'eu-west-1',
  accountId: '111122223333',
  accountName: 'Sandbox',
  roleName: 'Developer',
};
const ACCOUNTS: Record<string, { name: string; roles: string[] }> = {
  '444455556666': { name: 'Production', roles: ['ReadOnly'] },
  '111122223333': { name: 'Sandbox', roles: ['Developer', 'ReadOnly'] },
};
const signedOut = {
  ...{ userCode: null, verificationUri: null, codeExpiresAt: null },
  ...{ endsAt: null, problem: null },
};

/** Made up: no private key belongs to them. */
const peersOf = (config: SecretSourceConfig) =>
  config.kind === 'vpn_wireguard'
    ? machineAddresses(config).map((address, index) => ({
        address,
        publicKey: btoa(`machine-${String(index).padStart(2, '0')}-public-key-of-a-demo!`),
        inUse: index === 0,
      }))
    : [];
const identityOf = (id: string, config: SecretSourceConfig): SourceIdentity | null =>
  (config.kind === 'vault' || config.kind === 'aws_role') && usesIdentity(config)
    ? {
        issuer: 'https://yoke.example.test/api/v1/identity',
        subject: `organization:${demoId('001', 1)}:connection:${id}`,
        audience: config.audience,
        reachable: true,
      }
    : null;

export const VAULT_PROBLEM = 'Vault refused the credential';

export function secretSources(now: number): SecretSourceView[] {
  const at = timestamps(now);
  const source = (
    view: Pick<SecretSourceView, 'id' | 'name' | 'config'> & Partial<SecretSourceView>,
    fingerprint: string,
    usedMs: number | null,
  ): SecretSourceView => ({
    scope: 'organization',
    projectId: null,
    status: 'active',
    required: false,
    failure: null,
    version: 1,
    validation: { checkedAt: at(-50 * MINUTE), problem: null },
    bindings: 0,
    identity: null,
    signIn: null,
    lastUsedAt: usedMs === null ? null : at(usedMs),
    createdAt: at(-16 * DAY),
    credential: {
      fingerprint,
      version: 1,
      createdAt: at(-16 * DAY),
      rotatedAt: null,
      lastUsedAt: usedMs === null ? null : at(usedMs),
    },
    ...view,
  });
  return [
    source(
      { id: SOURCE_IDS.deploy, name: 'Deploy token', config: { kind: 'static' } },
      '5d41c0a9',
      -8 * MINUTE,
    ),
    source(
      {
        id: SOURCE_IDS.database,
        name: 'Production database',
        config: {
          kind: 'vault',
          address: 'https://vault.example.test',
          auth: 'approle',
          authMount: 'approle',
          audience: 'vault',
          engine: 'dynamic',
          mount: 'secret',
          path: 'database/creds/readonly',
          tokenPolicies: [],
          tokenSeconds: 3600,
        },
        required: true,
        failure: { since: at(-2 * 60 * MINUTE), code: 'unavailable', problem: VAULT_PROBLEM, sessions: 1 },
        validation: { checkedAt: at(-20 * MINUTE), problem: VAULT_PROBLEM },
      },
      'b90e77f1',
      -2 * 60 * MINUTE,
    ),
    source(
      {
        id: SOURCE_IDS.reports,
        name: 'Reports bucket',
        projectId: demoId('003', 2),
        config: {
          kind: 'aws_role',
          region: 'eu-west-1',
          roleArn: 'arn:aws:iam::123456789012:role/agents/reports',
          sessionName: 'yoke-{sessionId}',
          durationSeconds: 3600,
          auth: 'access_key',
          audience: 'sts.amazonaws.com',
          sessionTags: true,
        },
        validation: { checkedAt: null, problem: null },
      },
      '0c7721de',
      null,
    ),
    source(
      {
        id: SOURCE_IDS.registry,
        name: 'Old registry key',
        config: { kind: 'static' },
        status: 'disabled',
        validation: { checkedAt: null, problem: null },
      },
      'e15f3b20',
      -6 * DAY,
    ),
    {
      ...source({ id: SOURCE_IDS.cloud, name: 'Staging account', config: CLOUD }, '', -3 * MINUTE),
      credential: null,
      identity: identityOf(SOURCE_IDS.cloud, CLOUD),
    },
    {
      ...source({ id: SOURCE_IDS.office, name: 'Office network', config: OFFICE }, '', -8 * MINUTE),
      credential: null,
    },
    {
      ...source({ id: SOURCE_IDS.portal, name: 'Sandbox account', config: PORTAL }, '', -30 * MINUTE),
      credential: null,
      signIn: {
        ...signedOut,
        status: 'signed_in',
        user: ME.user,
        pollSeconds: 5,
        signedInAt: at(-2 * DAY),
      },
    },
    source(
      { id: SOURCE_IDS.own, name: 'My package registry', scope: 'personal', config: { kind: 'static' } },
      '71fe02bd',
      -4 * 60 * MINUTE,
    ),
  ];
}

/** As after a night: AWS renews the sign-in no more. */
const withEndedSignIn = (now: number) => (source: SecretSourceView) =>
  source.id === SOURCE_IDS.portal && source.signIn
    ? {
        ...source,
        signIn: { ...source.signIn, status: 'ended' as const, problem: 'AWS ended the sign-in' },
        failure: {
          since: timestamps(now)(-90 * MINUTE),
          code: 'sign_in_required' as const,
          problem: 'its AWS sign-in has expired',
          sessions: 3,
        },
      }
    : source;

const problemOf = ({ status, failure, createdAt }: SecretSourceView) =>
  status === 'disabled'
    ? { code: 'disabled' as const, reason: 'it is disabled', since: createdAt }
    : failure && { code: failure.code, reason: failure.problem, since: failure.since };
const refOf = (source: SecretSourceView): SecretBindingView['source'] => {
  const { id, name, config, status, scope, required, signIn } = source;
  return {
    ...{ id, name, kind: config.kind, status, scope, required },
    problem: problemOf(source),
    signIn: signIn && {
      status: signIn.status,
      endsAt: signIn.endsAt,
      own: signIn.user?.id === ME.user.id,
    },
  };
};

export function secretBindings(now: number): SecretBindingView[] {
  const sources = new Map(secretSources(now).map((source) => [source.id, source]));
  const binding = (
    name: keyof typeof BINDING_IDS,
    change: Pick<SecretBindingView, 'mode' | 'delivery'>,
  ): SecretBindingView[] => {
    const source = sources.get(SOURCE_IDS[name]);
    if (!source) return [];
    return [
      {
        id: BINDING_IDS[name],
        source: refOf(source),
        projectId: source.projectId,
        createdAt: timestamps(now)(-15 * DAY),
        ...change,
      },
    ];
  };
  return [
    ...binding('deploy', {
      mode: 'always',
      delivery: { type: 'environment', variables: { DEPLOY_TOKEN: 'value' } },
    }),
    ...binding('database', {
      mode: 'optional',
      delivery: { type: 'environment', variables: { PGUSER: 'username', PGPASSWORD: 'password' } },
    }),
    ...binding('reports', { mode: 'optional', delivery: { type: 'aws_container' } }),
    ...binding('registry', {
      mode: 'optional',
      delivery: { type: 'environment', variables: { REGISTRY_KEY: 'value' } },
    }),
    ...binding('own', {
      mode: 'always',
      delivery: { type: 'environment', variables: { NPM_TOKEN: 'value' } },
    }),
    ...binding('office', { mode: 'optional', delivery: { type: 'private_network', required: false } }),
  ];
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const page = (items: unknown[]) => json({ items, nextCursor: null });
const refuse = (status: number, code: string, message: string) => json({ error: { code, message } }, status);
const gone = () => new Response(null, { status: 204 });

/** The part of the demo backend behind the secrets. Credentials go nowhere. */
export function createDemoSecrets(now: number) {
  const awsEnded = sessionStorage.getItem(AWS_ENDED_KEY) !== null;
  let sources = awsEnded ? secretSources(now).map(withEndedSignIn(now)) : secretSources(now);
  let bindings = secretBindings(now);
  const portal = sources.find(({ id }) => id === SOURCE_IDS.portal);
  if (awsEnded && portal) {
    bindings = [
      ...bindings,
      {
        ...{ id: BINDING_IDS.portal, source: refOf(portal), projectId: null, mode: 'always' },
        ...{ delivery: { type: 'aws_container' }, createdAt: timestamps(now)(-2 * DAY) },
      },
    ];
  }
  const leftOut = new Map<string, string[]>();
  const withoutToken = new Set<string>();
  const chosen = new Map<string, string[]>([
    [SESSION_IDS.secrets, [BINDING_IDS.database]],
    [SESSION_IDS.approval, [BINDING_IDS.office]],
  ]);

  const viewOf = (source: SecretSourceView): SecretSourceView => ({
    ...source,
    bindings: bindings.filter((binding) => binding.source.id === source.id).length,
  });
  const save = (next: SecretSourceView, status = 200) => {
    sources = [...sources.filter(({ id }) => id !== next.id), next].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    bindings = bindings.map((binding) =>
      binding.source.id === next.id ? { ...binding, source: refOf(next) } : binding,
    );
    return json(viewOf(next), status);
  };
  const newCredential = (version: number) => ({
    fingerprint: crypto.randomUUID().slice(0, 8),
    version,
    createdAt: new Date().toISOString(),
    rotatedAt: version > 1 ? new Date().toISOString() : null,
    lastUsedAt: null,
  });

  function createSource(body: unknown) {
    const { name, scope, projectId, config, required } = CreateSecretSource.parse(body);
    const id = crypto.randomUUID();
    const identity = identityOf(id, config);
    if (sources.some((source) => source.name === name && source.scope === scope)) {
      return refuse(409, 'conflict', 'a connection with this name already exists here');
    }
    return save(
      {
        id,
        name,
        scope,
        projectId: projectId ?? null,
        status: 'active',
        config,
        version: 1,
        credential: identity || config.kind === 'aws_sso' ? null : newCredential(1),
        identity,
        signIn: null,
        lastUsedAt: null,
        validation: { checkedAt: null, problem: null },
        ...{ required, failure: null },
        bindings: 0,
        createdAt: new Date().toISOString(),
      },
      201,
    );
  }

  function changeSource(source: SecretSourceView, method: string, action: string | undefined, body: unknown) {
    if (action === 'configuration') {
      const version = source.version + 1;
      const { config } = PutSecretSourceConfiguration.parse(body);
      const identity = identityOf(source.id, config);
      return save({
        ...source,
        config,
        version,
        credential: identity || config.kind === 'aws_sso' ? null : newCredential(version),
        identity,
        validation: { checkedAt: null, problem: null },
      });
    }
    if (action === 'aws-sign-in') {
      if (method === 'DELETE') return save({ ...source, signIn: null });
      // Confirmed a while after somebody began.
      const began = source.signIn?.status === 'pending' ? source.signIn.codeExpiresAt : null;
      // Nobody does in the state for pictures, which take longer.
      const done = !awsEnded && began !== null && Date.parse(began) - Date.now() < 10 * MINUTE - 8_000;
      const signIn: AwsSignInView = done
        ? {
            ...signedOut,
            status: 'signed_in',
            user: ME.user,
            pollSeconds: 2,
            signedInAt: new Date().toISOString(),
          }
        : {
            ...{ status: 'pending', user: ME.user, userCode: 'ABCD-EFGH', pollSeconds: 2 },
            ...{ signedInAt: null, endsAt: null, problem: null },
            verificationUri: 'https://device.example.test/?user_code=ABCD-EFGH',
            codeExpiresAt: began ?? new Date(Date.now() + 10 * MINUTE).toISOString(),
          };
      return save({ ...source, signIn, failure: done ? null : source.failure });
    }
    if (action === 'validate') {
      const { problem } = source.validation;
      return save({ ...source, validation: { checkedAt: new Date().toISOString(), problem } });
    }
    if (method === 'DELETE') {
      sources = sources.filter(({ id }) => id !== source.id);
      bindings = bindings.filter((binding) => binding.source.id !== source.id);
      return gone();
    }
    const { name, status, required = source.required } = UpdateSecretSource.parse(body);
    return save({ ...source, required, ...(name && { name }), ...(status && { status }) });
  }

  function createBinding(body: unknown) {
    const { sourceId, projectId, mode, delivery } = CreateSecretBinding.parse(body);
    const source = sources.find(({ id }) => id === sourceId);
    if (!source) return refuse(404, 'not_found', 'secret source not found');
    const place = projectId ?? source.projectId;
    const names = Object.keys(deliveredVariables(delivery));
    for (const other of mode === 'always' ? bindings : []) {
      if (other.mode !== 'always' || other.projectId !== place) continue;
      const both = Object.keys(deliveredVariables(other.delivery)).find((name) => names.includes(name));
      if (both === undefined) continue;
      return refuse(409, 'conflict', `the connection "${other.source.name}" already sets ${both} here`);
    }
    const binding: SecretBindingView = {
      id: crypto.randomUUID(),
      source: refOf(source),
      projectId: place,
      mode,
      delivery,
      createdAt: new Date().toISOString(),
    };
    bindings = [...bindings, binding];
    return json(binding, 201);
  }

  const inProject = (projectId: string | null) =>
    bindings.filter((item) => projectId === null || item.projectId === null || item.projectId === projectId);

  /** `null` for a resource that is not about secrets. */
  function route(
    method: string,
    path: string[],
    url: URL,
    body: unknown,
    { admin }: { admin: boolean },
  ): Response | null {
    const [resource, id, action] = path;
    if (resource === 'secret-bindings') {
      if (method === 'GET') return page(inProject(url.searchParams.get('projectId')));
      if (method === 'POST') return createBinding(body);
      bindings = bindings.filter((binding) => binding.id !== id);
      return gone();
    }
    if (resource !== 'secret-sources') return null;
    if (id === undefined) {
      if (method !== 'GET') return createSource(body);
      return page(sources.filter(({ scope }) => admin || scope === 'personal').map(viewOf));
    }
    const source = sources.find((item) => item.id === id);
    if (!source) return refuse(404, 'not_found', 'secret source not found');
    if (action === 'aws-accounts') {
      if (path[3] === undefined) {
        return page(Object.entries(ACCOUNTS).map(([accountId, { name }]) => ({ id: accountId, name })));
      }
      return page((ACCOUNTS[path[3]]?.roles ?? []).map((name) => ({ name })));
    }
    if (action === 'peers') return page(peersOf(source.config));
    return method === 'GET' ? json(viewOf(source)) : changeSource(source, method, action, body);
  }

  const choose = (sessionId: string, bindingIds: string[], leftOutIds?: string[]) => {
    chosen.set(sessionId, bindingIds);
    if (leftOutIds) leftOut.set(sessionId, leftOutIds);
  };
  function sessionRoute(session: { id: string; projectId: string }, method: string, body: unknown) {
    if (method === 'PUT') {
      const { bindingIds, leftOutBindingIds, githubToken } = PutSessionSecretBindings.parse(body);
      if (githubToken === true) withoutToken.delete(session.id);
      if (githubToken === false) withoutToken.add(session.id);
      choose(session.id, bindingIds, leftOutBindingIds);
    }
    const ids = chosen.get(session.id) ?? [];
    const without = leftOut.get(session.id) ?? [];
    const all = inProject(session.projectId);
    return json({
      items: all
        .filter(({ id, mode }) => (mode === 'always' ? !without.includes(id) : ids.includes(id)))
        .map((binding) => ({ ...binding, chosen: ids.includes(binding.id) })),
      leftOut: all.filter(({ id }) => without.includes(id)),
      availability: 'machine',
      githubToken: {
        state: withoutToken.has(session.id) ? 'off' : 'given',
        ...{ account: 'octo-example', auth: 'app' },
      },
      nextCursor: null,
    });
  }
  /** They answer at once, those of a source that is disabled too. */
  function networksRoute(session: { id: string }) {
    const ids = chosen.get(session.id) ?? [];
    return page(
      bindings.flatMap(({ id, mode, delivery, source: { id: sourceId, name, status } }) => {
        const config = sources.find((source) => source.id === sourceId)?.config;
        if (delivery.type !== 'private_network' || config?.kind !== 'vpn_wireguard') return [];
        if (mode === 'optional' && !ids.includes(id)) return [];
        const off = status === 'disabled';
        const network: MachineNetworkView = {
          sourceId,
          name,
          state: off ? 'failed' : 'connected',
          problem: off ? 'it is disabled' : null,
          required: delivery.required,
          address: off ? null : config.firstAddress,
          routes: config.routes,
          changedAt: timestamps(now)(-6 * MINUTE),
        };
        return [network];
      }),
    );
  }
  return { route, sessionRoute, networksRoute, choose };
}
