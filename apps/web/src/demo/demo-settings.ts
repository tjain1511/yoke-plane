import {
  type AccountLimits,
  CreateHarnessAccount,
  CreateProviderProfile,
  CreateProviderProfileVersion,
  type ComputeKind,
  type HarnessAccountView,
  type HarnessView,
  type ProviderProfileDetail,
  type ProviderProfileList,
  type ProviderProfileVersionView,
  MachineOutline,
  ProviderProfileView,
  type ProviderRegion,
  type RemovingProfile,
  HarnessSignInAnswer,
  type RefreshedLimits,
  RotateHarnessAccount,
  StartHarnessSignIn,
  type SessionDefaults,
  UpdateProviderProfile,
} from '@yoke/contracts';
import { COLLEAGUE_ID, demoId, LIMITS, ME, personOf, timestamps } from './demo-data.ts';
import { harnessModels } from './demo-models.ts';

/** As measured by a platform in Europe. */
export const PROVIDER_REGIONS: ProviderRegion[] = (
  [
    ['aws-ec2', 'eu-west-1', 'Ireland', 12],
    ['aws-ec2', 'eu-central-1', 'Frankfurt', 24],
    ['daytona', 'eu-central-fra-1', 'Frankfurt', 24],
    ['railway', 'europe-west4-drams3a', 'Amsterdam', 24],
    ['aws-ec2', 'us-east-1', 'Virginia', 78],
    ['daytona', 'us-east-ash-1', 'Virginia', 78],
    ['aws-ec2', 'ap-southeast-1', 'Singapore', 171],
    ['railway', 'asia-southeast1-eqsg3a', 'Singapore', 171],
  ] as const
).map(([kind, region, place, distanceMs]) => ({ kind, region, place, distanceMs }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const PROFILE_IDS = {
  team: demoId('010', 1),
  refused: demoId('010', 2),
  local: demoId('010', 3),
  aws: demoId('010', 4),
  railway: demoId('010', 5),
  removing: demoId('010', 6),
} as const;
export const ACCOUNT_IDS = { own: demoId('011', 1), shared: demoId('011', 2) } as const;

/** What a session gets that names no provider: the local one, which every harness can use. */
export const SESSION_DEFAULTS: SessionDefaults = {
  ...LIMITS,
  provider: {
    allowedProfileIds: [],
    defaultProfileIds: {
      fake: PROFILE_IDS.local,
      'claude-code': PROFILE_IDS.local,
      codex: PROFILE_IDS.local,
    },
  },
};

export const TEAM_NOTE = 'For heavy builds and long test runs. Costs more while it runs.';

const DAYTONA = {
  isolation: 'microvm',
  pause: 'disk',
  maxLifetimeSeconds: null,
  maxCpu: 4,
  maxMemoryMib: 8192,
  harnesses: ['claude-code', 'codex'],
};
const AWS = {
  isolation: 'vm',
  pause: 'disk',
  maxLifetimeSeconds: null,
  maxCpu: 2,
  maxMemoryMib: 2048,
  harnesses: ['codex'],
};
const RAILWAY = {
  isolation: 'microvm',
  pause: 'none',
  maxLifetimeSeconds: 7200,
  maxCpu: 2,
  maxMemoryMib: 1907,
  harnesses: [],
};
const CAPABILITIES: Partial<Record<ComputeKind, object>> = {
  daytona: DAYTONA,
  'aws-ec2': AWS,
  railway: RAILWAY,
};

export function providerDetails(now: number): ProviderProfileDetail[] {
  const at = timestamps(now);
  const credential = (fingerprint: string, version: number, usedMs: number | null) => ({
    fingerprint,
    version,
    createdAt: at(-20 * DAY),
    rotatedAt: version > 1 ? at(-2 * DAY) : null,
    lastUsedAt: usedMs === null ? null : at(usedMs),
  });
  const teamKey = credential('3fa9c1d2', 1, -12 * MINUTE);
  const region = { region: 'eu', cpu: 2, cpuMax: 8, memoryMib: 4096, memoryMaxMib: 32_768, diskMib: 10_240 };
  return [
    detail({ id: PROFILE_IDS.local, kind: 'local', name: 'Local' }, [
      {
        version: 1,
        current: true,
        config: {},
        capabilities: { isolation: 'process', pause: 'memory', maxLifetimeSeconds: null, harnesses: null },
        validation: { state: 'valid', checkedAt: at(-20 * DAY), problems: [] },
        credential: null,
        createdAt: at(-20 * DAY),
      },
    ]),
    detail({ id: PROFILE_IDS.refused, kind: 'daytona', name: 'sandbox-us', disabled: true }, [
      {
        version: 1,
        current: true,
        config: { region: 'us-west-9', cpu: 16 },
        capabilities: {},
        validation: {
          state: 'invalid',
          checkedAt: at(-5 * MINUTE),
          problems: [
            'region: Daytona has no region "us-west-9"',
            'cpu: this account can use at most 4 cores for one machine',
          ],
        },
        credential: credential('b07712ee', 1, -5 * MINUTE),
        createdAt: at(-6 * MINUTE),
      },
    ]),
    detail({ id: PROFILE_IDS.team, kind: 'daytona', name: 'team-eu', note: TEAM_NOTE }, [
      {
        version: 2,
        current: true,
        config: {
          ...region,
          harnesses: [
            { kind: 'claude-code', version: '2.1.358' },
            { kind: 'codex', version: '0.179.0' },
          ],
        },
        capabilities: DAYTONA,
        validation: { state: 'valid', checkedAt: at(-2 * DAY), problems: [] },
        credential: teamKey,
        createdAt: at(-2 * DAY),
      },
      {
        version: 1,
        current: false,
        config: region,
        capabilities: { ...DAYTONA, harnesses: [] },
        validation: { state: 'valid', checkedAt: at(-20 * DAY), problems: [] },
        credential: teamKey,
        createdAt: at(-20 * DAY),
      },
    ]),
    detail({ id: PROFILE_IDS.aws, kind: 'aws-ec2', name: 'aws-ireland' }, [
      {
        version: 1,
        current: true,
        config: {
          region: 'eu-west-1',
          instanceType: 't3.small',
          volumeGib: 24,
          harnesses: [{ kind: 'codex', version: '0.179.0' }],
        },
        capabilities: AWS,
        validation: { state: 'valid', checkedAt: at(-3 * DAY), problems: [] },
        credential: credential('c81e02fa', 1, -40 * MINUTE),
        createdAt: at(-3 * DAY),
      },
    ]),
    detail({ id: PROFILE_IDS.railway, kind: 'railway', name: 'railway-trial' }, [
      {
        version: 1,
        current: true,
        config: { projectId: '7d1f8a52-3b0c-4c55-9b7e-2f6a90c1d3e4', environment: 'production' },
        capabilities: RAILWAY,
        validation: { state: 'valid', checkedAt: at(-DAY), problems: [] },
        credential: credential('5e90ab17', 1, null),
        createdAt: at(-DAY),
      },
    ]),
  ];
}

const emptyToNull = (note: string | null | undefined) => (note === '' ? null : (note ?? null));

/** The api reads this from the configuration too, with the defaults of each provider. */
function outlineOf(kind: ComputeKind, config: Record<string, unknown>): MachineOutline {
  const number = (name: string, times = 1) => {
    const value = config[name];
    return typeof value === 'number' ? value * times : undefined;
  };
  const range = (min?: number, max?: number) => (min ?? max) && { min, max };
  const same = (value?: number) => range(value, value);
  const region = typeof config['region'] === 'string' ? config['region'] : undefined;
  return MachineOutline.parse(
    {
      local: {},
      daytona: {
        region,
        vcpus: range(number('cpu', 2) ?? 2, number('cpuMax', 2)),
        memoryMib: range(number('memoryMib') ?? 2048, number('memoryMaxMib')),
        diskMib: range(number('diskMib'), number('diskMaxMib')),
      },
      'aws-ec2': {
        region,
        instanceType: config['instanceType'] ?? 't3.small',
        diskMib: same(number('volumeGib', 1024) ?? 16_384),
      },
      railway: { region, vcpus: same(number('cpu')), memoryMib: same(number('memoryMib')) },
    }[kind],
  );
}

function detail(
  profile: Pick<ProviderProfileView, 'id' | 'kind' | 'name'> & { note?: string | null; disabled?: boolean },
  versions: ProviderProfileVersionView[],
): ProviderProfileDetail {
  const current = versions.find((version) => version.current);
  if (!current) throw new Error('a profile has a current version');
  const { version, config, capabilities, validation, credential } = current;
  return {
    note: null,
    machine: outlineOf(profile.kind, config),
    disabled: false,
    projectId: null,
    credentialsReplaced: false,
    ...profile,
    version,
    capabilities,
    validation,
    credential,
    versions,
  };
}

/** Deleted, but its provider refuses the key that the cleanup needs. */
export const removingProfile = (now: number): RemovingProfile => ({
  id: PROFILE_IDS.removing,
  kind: 'daytona',
  name: 'team-us',
  credentialsReplaced: false,
  error: 'Daytona refused the API key',
  requestedAt: timestamps(now)(-2 * HOUR),
});

export const listProfiles = (
  details: ProviderProfileDetail[],
  removing: RemovingProfile[] = [],
): ProviderProfileList => ({
  items: details.map((profile) => ProviderProfileView.parse(profile)),
  nextCursor: null,
  offeredKinds: ['daytona', 'aws-ec2', 'railway', 'local'],
  removing,
});

export function harnessAccounts(now: number): HarnessAccountView[] {
  const at = timestamps(now);
  return [
    {
      id: ACCOUNT_IDS.own,
      harness: 'claude-code',
      mode: 'subscription_stored',
      label: 'My Claude plan',
      scope: 'personal',
      status: 'active',
      createdAt: at(-9 * DAY),
      credential: {
        fingerprint: '91c40e7b',
        version: 2,
        createdAt: at(-9 * DAY),
        rotatedAt: at(-DAY),
        lastUsedAt: at(-4 * MINUTE),
      },
      rest: null,
    },
    {
      id: ACCOUNT_IDS.shared,
      harness: 'claude-code',
      mode: 'api_key',
      label: 'Acme shared key',
      scope: 'organization',
      status: 'active',
      createdAt: at(-20 * DAY),
      credential: {
        fingerprint: '0d5e22a8',
        version: 1,
        createdAt: at(-20 * DAY),
        rotatedAt: null,
        lastUsedAt: null,
      },
      rest: null,
    },
  ];
}

/** Plans of the demo: one that is filling up, and one whose harness reported nothing yet. */
export function demoAccountLimits(now: number, owner: 'me' | 'all'): AccountLimits[] {
  const at = timestamps(now);
  const observedAt = at(-4 * MINUTE);
  const own: AccountLimits = {
    account: { id: ACCOUNT_IDS.own, harness: 'claude-code', label: 'My Claude plan', scope: 'personal' },
    owner: ME.user,
    plan: null,
    windows: [
      {
        ...{ id: 'five_hour', scope: null, minutes: 300, usedPercent: 86 },
        ...{ resetsAt: at(100 * MINUTE), observedAt },
      },
      {
        ...{ id: 'seven_day', scope: null, minutes: 10_080, usedPercent: 41 },
        ...{ resetsAt: at(3 * DAY), observedAt },
      },
    ],
    observedAt,
    source: 'turn',
    lastHit: {
      ...{ window: 'five_hour', minutes: 300, resetsAt: at(-26 * HOUR) },
      ...{ at: at(-29 * HOUR), turnId: demoId('006', 90) },
    },
    counted: [],
  };
  const colleague: AccountLimits = {
    account: { id: demoId('011', 3), harness: 'codex', label: 'Grace’s ChatGPT plan', scope: 'personal' },
    ...{ owner: personOf(COLLEAGUE_ID), plan: null, windows: [], observedAt: null, lastHit: null },
    source: null,
    counted: [
      { minutes: 300, tokens: 412_000 },
      { minutes: 10_080, tokens: 6_310_000 },
    ],
  };
  return owner === 'all' ? [own, colleague] : [own];
}

/** A plan that was just added. Its vendor can be asked, and no turn has reported anything. */
function silentLimits({ id, harness, label, scope }: HarnessAccountView): AccountLimits {
  return {
    account: { id, harness, label, scope },
    ...{ owner: ME.user, plan: null, windows: [], observedAt: null, source: null, lastHit: null },
    counted: [
      { minutes: 300, tokens: 0 },
      { minutes: 10_080, tokens: 0 },
    ],
  };
}

/** What comes of asking the vendor: numbers for Codex, and for the others what they had. */
export function demoRefresh(limits: AccountLimits, now: number): RefreshedLimits {
  if (limits.account.harness !== 'codex') return { outcome: 'unsupported', limits };
  const at = timestamps(now);
  const observedAt = at(0);
  const windows = [
    {
      ...{ id: 'codex/300', scope: null, minutes: 300, usedPercent: 23 },
      ...{ resetsAt: at(170 * MINUTE), observedAt },
    },
    {
      ...{ id: 'codex/10080', scope: null, minutes: 10_080, usedPercent: 64 },
      ...{ resetsAt: at(5 * DAY), observedAt },
    },
  ];
  return {
    outcome: 'live',
    limits: { ...limits, plan: 'plus', windows, observedAt, source: 'live', counted: [] },
  };
}

/** With `everything`, as after an administrator enabled Antigravity too. */
export function harnesses(accounts: HarnessAccountView[], { everything = false } = {}): HarnessView[] {
  const modes: HarnessView['authModes'] = [
    { mode: 'api_key', enabled: true, reason: null },
    { mode: 'subscription_stored', enabled: true, reason: null },
    {
      mode: 'subscription_in_session',
      enabled: false,
      reason: 'signing in inside a session is not supported yet',
    },
  ];
  const view = (kind: HarnessView['kind'], change: Partial<HarnessView> = {}): HarnessView => ({
    kind,
    enabled: true,
    requiresAccount: true,
    signIn: false,
    liveApproval: true,
    authModes: modes,
    accounts: accounts
      .filter(({ harness }) => harness === kind)
      .map(({ id, label, scope, mode }) => ({ id, label, scope, mode })),
    ...change,
  });
  return [
    view('fake', { requiresAccount: false, authModes: [] }),
    view('claude-code'),
    view('codex'),
    view('antigravity', { enabled: everything, signIn: true }),
  ];
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const refuse = (status: number, code: string, message: string) => json({ error: { code, message } }, status);

/** The part of the demo backend behind the settings pages. Secrets go nowhere. */
export function createDemoSettings(now: number) {
  let profiles = providerDetails(now);
  let removing = [removingProfile(now)];
  let accounts = harnessAccounts(now);
  const refreshed = new Map<string, AccountLimits>();
  let signIn: { id: string; input: StartHarnessSignIn } | undefined;
  const newCredential = () => ({
    fingerprint: crypto.randomUUID().slice(0, 8),
    version: 1,
    createdAt: new Date().toISOString(),
    rotatedAt: null,
    lastUsedAt: null,
  });

  const save = (
    { id, kind, name, note }: ProviderProfileDetail,
    disabled: boolean,
    versions: ProviderProfileVersionView[],
  ) => {
    const saved = detail({ id, kind, name, note, disabled }, versions);
    profiles = [...profiles.filter((profile) => profile.id !== id), saved].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    return saved;
  };
  const draft = (version: number, config: object, credential: ProviderProfileVersionView['credential']) => ({
    version,
    current: version === 1,
    config: { ...config },
    capabilities: {},
    validation: { state: 'draft' as const, checkedAt: null, problems: [] },
    credential,
    createdAt: new Date().toISOString(),
  });

  /** What nobody needs goes at once; what had machines is cleaned up for a moment first. */
  function deleteProfile({ id, kind, name, credentialsReplaced, validation }: ProviderProfileDetail) {
    if (Object.values(SESSION_DEFAULTS.provider.defaultProfileIds).includes(id)) {
      const message = 'the provider profile is still in use (settings: provider.defaultProfileId)';
      return refuse(409, 'conflict', message);
    }
    profiles = profiles.filter((profile) => profile.id !== id);
    if (validation.state !== 'valid') return json({ state: 'removed' });
    const requestedAt = new Date().toISOString();
    removing = [...removing, { id, kind, name, credentialsReplaced, error: null, requestedAt }];
    return json({ state: 'removing' });
  }

  const nameTaken = (name: string, except?: string) =>
    [...profiles, ...removing].some((profile) => profile.name === name && profile.id !== except);
  const refuseName = () => refuse(409, 'conflict', 'a provider profile with this name already exists');

  function updateProfile(profile: ProviderProfileDetail, body: unknown) {
    const { name = profile.name, note = profile.note } = UpdateProviderProfile.parse(body);
    if (nameTaken(name, profile.id)) return refuseName();
    return json(save({ ...profile, name, note: emptyToNull(note) }, profile.disabled, profile.versions));
  }

  function changeProfile(profile: ProviderProfileDetail, action: string | undefined, body: unknown) {
    const { versions, disabled } = profile;
    if (action === 'disable') return json(save(profile, true, versions));
    if (action === 'versions') {
      const { config, credentials } = CreateProviderProfileVersion.parse(body);
      const [latest] = versions;
      const credential = credentials ? newCredential() : (latest?.credential ?? null);
      const next = draft(versions.length + 1, config ?? latest?.config ?? {}, credential);
      return json(save(profile, disabled, [next, ...versions]), 201);
    }
    const { version } = body as { version: number };
    if (action === 'enable') {
      return json(
        save(
          profile,
          false,
          versions.map((item) => ({ ...item, current: item.version === version })),
        ),
      );
    }
    const checked = versions.map((item) => {
      if (item.version !== version) return item;
      const region = item.config['region'];
      const known = profile.kind !== 'daytona' || region === undefined || region === 'eu' || region === 'us';
      return {
        ...item,
        capabilities: known ? { ...CAPABILITIES[profile.kind], harnesses: null } : {},
        validation: {
          state: known ? ('valid' as const) : ('invalid' as const),
          checkedAt: new Date().toISOString(),
          problems: known ? [] : [`region: Daytona has no region ${JSON.stringify(region)}`],
        },
      };
    });
    return json(save(profile, disabled, checked));
  }

  /** Takes any code. `wrong` is refused, and `plans` belongs to somebody with two. */
  function answerSignIn(method: string, id: string | undefined, body: unknown): Response {
    if (id === undefined) {
      signIn = { id: crypto.randomUUID(), input: StartHarnessSignIn.parse(body) };
      return json({
        id: signIn.id,
        authorizationUrl: 'https://accounts.google.com/',
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      });
    }
    if (signIn?.id !== id) return refuse(404, 'not_found', 'sign-in not found');
    if (method === 'DELETE') {
      signIn = undefined;
      return new Response(null, { status: 204 });
    }
    const answer = HarnessSignInAnswer.parse(body);
    const email = 'person@example.test';
    if ('code' in answer && answer.code === 'plans') {
      return json({ step: 'choose_plan', email, plans: ['Google AI Pro', 'Example Workspace'] });
    }
    const { input } = signIn;
    signIn = undefined;
    if ('code' in answer && answer.code === 'wrong') {
      const error = {
        code: 'harness_sign_in_failed',
        message: 'Google did not accept the code',
        details: { reason: 'code_refused' },
      };
      return json({ error }, 422);
    }
    const before = 'accountId' in input ? accounts.find((item) => item.id === input.accountId) : undefined;
    const account: HarnessAccountView = {
      ...('label' in input
        ? { harness: input.harness, label: input.label }
        : { harness: 'antigravity', label: '' }),
      id: crypto.randomUUID(),
      mode: 'subscription_stored',
      scope: 'personal',
      status: 'active',
      createdAt: new Date().toISOString(),
      rest: null,
      ...before,
      credential: { ...newCredential(), version: (before?.credential.version ?? 0) + 1 },
    };
    accounts = [...accounts.filter((item) => item.id !== account.id), account];
    return json({ step: 'done', email, account });
  }

  /** `null` for a resource that is not one of these pages. */
  function route(method: string, path: string[], body: unknown, owner: 'me' | 'all' = 'me'): Response | null {
    const [resource, id, action] = path;
    if (resource === 'harnesses')
      return json({ items: harnesses(accounts, { everything: true }), nextCursor: null });
    if (resource === 'session-defaults') return json(SESSION_DEFAULTS);
    if (resource === 'harness-models') return json({ items: harnessModels(), nextCursor: null });
    if (resource === 'provider-regions') return json({ items: PROVIDER_REGIONS, nextCursor: null });
    if (resource === 'provider-profiles') {
      const cleanedUp = Date.now() - 15_000;
      removing = removing.filter((item) => item.error !== null || Date.parse(item.requestedAt) > cleanedUp);
      if (id !== undefined && action === 'remove-now') {
        if (!removing.some((item) => item.id === id)) {
          return refuse(404, 'not_found', 'There is no such provider profile.');
        }
        removing = removing.filter((item) => item.id !== id);
        return json({ state: 'removed' });
      }
      if (id !== undefined) {
        const profile = profiles.find((item) => item.id === id);
        if (!profile) return refuse(404, 'not_found', 'There is no such provider profile.');
        if (method === 'DELETE') return deleteProfile(profile);
        if (method === 'PATCH') return updateProfile(profile, body);
        return method === 'GET' ? json(profile) : changeProfile(profile, action, body);
      }
      if (method === 'GET') return json(listProfiles(profiles, removing));
      const { kind, name, note, ...input } = CreateProviderProfile.parse(body);
      if (nameTaken(name)) return refuseName();
      const first = draft(1, input.config, kind === 'local' ? null : newCredential());
      const created = detail(
        { id: crypto.randomUUID(), kind, name, note: emptyToNull(note), disabled: true },
        [first],
      );
      return json(save(created, true, [first]), 201);
    }
    if (resource === 'harness-sign-ins') return answerSignIn(method, id, body);
    if (resource === 'harness-accounts') {
      if (id === undefined && method === 'GET') return json({ items: accounts, nextCursor: null });
      const known = demoAccountLimits(Date.now(), owner);
      const plans = [
        ...known,
        ...accounts
          .filter(({ mode }) => mode === 'subscription_stored')
          .filter((account) => !known.some((limits) => limits.account.id === account.id))
          .map((account) => refreshed.get(account.id) ?? silentLimits(account)),
      ];
      if (id === 'limits') return json({ items: plans, nextCursor: null });
      if (action === 'limits') {
        const limits = plans.find((plan) => plan.account.id === id);
        if (!limits) return refuse(404, 'not_found', 'There is no such harness account.');
        const answer = demoRefresh(limits, Date.now());
        if (answer.outcome === 'live') refreshed.set(id ?? '', answer.limits);
        return json(answer);
      }
      if (id === undefined) {
        const { harness, mode, label, scope } = CreateHarnessAccount.parse(body);
        const created: HarnessAccountView = {
          id: crypto.randomUUID(),
          harness,
          mode,
          label,
          scope,
          status: 'active',
          createdAt: new Date().toISOString(),
          credential: newCredential(),
          rest: null,
        };
        accounts = [...accounts, created];
        return json(created, 201);
      }
      const account = accounts.find((item) => item.id === id);
      if (!account) return refuse(404, 'not_found', 'There is no such harness account.');
      if (method === 'DELETE') {
        accounts = accounts.filter((item) => item.id !== id);
        return json({ ...account, status: 'revoked' });
      }
      RotateHarnessAccount.parse(body);
      const { version } = account.credential;
      const rotated = {
        ...account,
        credential: { ...newCredential(), version: version + 1, rotatedAt: new Date().toISOString() },
      };
      accounts = accounts.map((item) => (item.id === id ? rotated : item));
      return json(rotated);
    }
    return null;
  }

  const providerOf = (profileId: string | undefined) => {
    const profile = profiles.find((item) => item.id === profileId);
    return profile && { id: profile.id, kind: profile.kind, name: profile.name };
  };
  return { route, providerOf };
}
