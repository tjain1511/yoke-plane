import {
  ComputeNotAllowedError,
  ComputeRejectedError,
  ComputeTimeoutError,
  machineOutline,
} from '@yoke/compute-adapters';
import {
  AwsEc2ProviderConfig,
  AwsEc2ProviderCredentials,
  type ComputeKind,
  CreateProviderProfile,
  CreateProviderProfileVersion,
  type CredentialView,
  DaytonaProviderConfig,
  DaytonaProviderCredentials,
  Id,
  LocalProviderConfig,
  type ProfileDeletion,
  type ProfileValidation,
  type ProviderProfileDetail,
  type ProviderProfileList,
  type ProviderProfileView,
  type ProviderRegionList,
  RailwayProviderConfig,
  RailwayProviderCredentials,
  SelectProfileVersion,
  UpdateProviderProfile,
} from '@yoke/contracts';
import {
  addProviderProfileVersion,
  beginProfileRemoval,
  createProviderProfile,
  disableProviderProfile,
  enableProviderProfile,
  eraseProviderProfile,
  finishProfileRemoval,
  getRemovalFacts,
  getRemovingProfile,
  hasReplacedCredentials,
  type JsonObject,
  listProviderProfiles,
  listProviderProfileVersions,
  listRemovingProfiles,
  lockProviderProfile,
  lockProviderProfileForRemoval,
  lockSettings,
  type ProviderProfile,
  recordProfileCheck,
  renameProviderProfile,
  setProviderProfileNote,
  shareCredentialWithEarlierVersions,
} from '@yoke/db';
import { decideRemoval, profileState, type RemovalBlocker, type RemovalFacts } from '@yoke/domain';
import {
  type ProviderCredentialValues,
  putProviderCredentials,
  resolveProviderCredentials,
  SecretUnavailableError,
} from '@yoke/secrets';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { appendUserAction } from '../audit.ts';
import { credentialView } from '../credential-view.ts';
import type { ApiDependencies } from '../dependencies.ts';
import { ApiError, notFound } from '../http/errors.ts';
import { requirePermission, runInTenant, type TenantCall, type TenantRoutes } from '../http/tenant.ts';
import { parse } from '../http/validation.ts';

const ProfileParams = z.object({ profileId: Id });

type Deps = Pick<
  ApiDependencies,
  'db' | 'clock' | 'config' | 'secrets' | 'computeAdapterFor' | 'providerRegions'
>;

/**
 * Compute providers of an organization. These routes take no `Idempotency-Key`: its record would hold
 * a hash of the credential. The unique name keeps a repeated create from making a second profile.
 */
export function registerProviderProfileRoutes(app: FastifyInstance, tenant: TenantRoutes, deps: Deps): void {
  const { secrets, config, computeAdapterFor } = deps;

  const credentialOf = async (
    { trx, ctx }: TenantCall,
    { credentialSecretId }: ProviderProfile,
  ): Promise<CredentialView | null> => {
    if (credentialSecretId === null) return null;
    const secret = await secrets.describe(trx, ctx, credentialSecretId);
    return secret ? credentialView(secret) : null;
  };

  const viewOf = async (call: TenantCall, profile: ProviderProfile): Promise<ProviderProfileView> => ({
    id: profile.id,
    kind: profile.kind,
    name: profile.name,
    note: profile.note,
    machine: machineOutline(profile.kind, profile.config),
    version: profile.version,
    projectId: profile.projectId,
    disabled: profile.disabled,
    capabilities: profile.capabilities,
    validation: validationOf(profile),
    credential: await credentialOf(call, profile),
    credentialsReplaced: await hasReplacedCredentials(call.trx, call.ctx, profile.id),
  });

  const detailOf = async (call: TenantCall, profileId: string): Promise<ProviderProfileDetail> => {
    const versions = await versionsOf(call, profileId);
    const current = versions.find(({ version, currentVersion }) => version === currentVersion);
    if (!current) throw notFound('provider profile');
    const items: ProviderProfileDetail['versions'] = [];
    for (const profile of versions) {
      items.push({
        version: profile.version,
        current: profile === current,
        config: profile.config,
        capabilities: profile.capabilities,
        validation: validationOf(profile),
        credential: await credentialOf(call, profile),
        createdAt: profile.createdAt.toISOString(),
      });
    }
    return { ...(await viewOf(call, current)), versions: items };
  };

  const offeredKinds: ComputeKind[] = ['daytona', 'aws-ec2', 'railway'];
  if (config.YOKE_ENV === 'development') offeredKinds.push('local');

  const requireKind = (kind: ComputeKind): void => {
    if (kind !== 'local' || offeredKinds.includes('local')) return;
    throw new ApiError('provider_incompatible', LOCAL_IN_PRODUCTION);
  };

  const audit = (call: TenantCall, action: string, profileId: string, detail: object, failed = false) =>
    appendUserAction(
      call.trx,
      {
        ...call.ctx,
        action: `provider_profile.${action}`,
        target: { type: 'provider_profile', id: profileId },
        outcome: failed ? 'failed' : 'ok',
        detail: { ...detail },
      },
      call.now,
    );

  /** Asks the provider. Everything that is wrong comes back as a problem that a user can read. */
  const check = async (
    profile: ProviderProfile,
    credentials: ProviderCredentialValues,
  ): Promise<{ problems: string[]; capabilities?: JsonObject }> => {
    const { id, kind, config: settings } = profile;
    const ctx = { profile: { id, kind, config: settings }, credentials };
    try {
      const adapter = computeAdapterFor(kind);
      const result = await adapter.validateProfile(ctx);
      if (!result.ok) return { problems: result.problems.map((text) => withoutValues(text, credentials)) };
      return { problems: [], capabilities: { ...(await adapter.capabilities(ctx)) } };
    } catch (error) {
      if (error instanceof ComputeNotAllowedError) {
        return { problems: error.problems.map((text) => withoutValues(text, credentials)) };
      }
      const expected = error instanceof ComputeTimeoutError || error instanceof ComputeRejectedError;
      if (!expected) throw error;
      return { problems: [withoutValues(error.message, credentials)] };
    }
  };

  app.get(
    '/provider-profiles',
    tenant(async (call): Promise<ProviderProfileList> => {
      requirePermission(call, 'project.read');
      const items: ProviderProfileView[] = [];
      for (const profile of await listProviderProfiles(call.trx, call.ctx)) {
        items.push(await viewOf(call, profile));
      }
      const removing = (await listRemovingProfiles(call.trx, call.ctx)).map((profile) => ({
        ...profile,
        requestedAt: profile.requestedAt.toISOString(),
      }));
      return { items, nextCursor: null, offeredKinds, removing };
    }),
  );

  // Measuring takes a while, so no transaction stays open.
  app.get('/provider-regions', async (request, reply): Promise<ProviderRegionList> => {
    const used = await runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, 'project.read');
      return (await listProviderProfiles(call.trx, call.ctx)).flatMap(({ kind, config }) =>
        kind === 'aws-ec2' ? [AwsEc2ProviderConfig.parse(config).region] : [],
      );
    });
    return { items: await deps.providerRegions.list(used), nextCursor: null };
  });

  app.get(
    '/provider-profiles/:profileId',
    tenant((call) => {
      requirePermission(call, 'project.read');
      return detailOf(call, profileIdOf(call));
    }),
  );

  app.post(
    '/provider-profiles',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      requirePermission(call, 'provider.manage');
      const input = parse(CreateProviderProfile, call.request.body);
      const { kind, name } = input;
      const note = noteOf(input.note);
      requireKind(kind);
      const profile = await createProviderProfile(trx, ctx, { kind, name, note, now });
      if (!profile.ok) throw nameTaken();
      const { id: profileId } = profile.value;
      const credentials = input.kind === 'local' ? undefined : input.credentials;
      const credentialSecretId = credentials
        ? await putProviderCredentials(secrets, trx, ctx, { name, values: present(credentials) })
        : null;
      await addProviderProfileVersion(trx, ctx, { profileId, config: input.config, credentialSecretId, now });
      await audit(call, 'create', profileId, {
        ...{ kind, name, credentials: credentials !== undefined },
        ...(note !== null && { note }),
      });
      call.reply.code(201);
      return detailOf(call, profileId);
    }),
  );

  app.patch(
    '/provider-profiles/:profileId',
    tenant(async (call) => {
      const { trx, ctx } = call;
      requirePermission(call, 'provider.manage');
      const profileId = profileIdOf(call);
      const { name, note } = parse(UpdateProviderProfile, call.request.body);
      await lockProviderProfile(trx, ctx, profileId);
      const [profile] = await versionsOf(call, profileId);
      if (!profile) throw notFound('provider profile');
      if (name !== undefined && name !== profile.name) {
        const renamed = await renameProviderProfile(trx, ctx, { profileId, name });
        if (!renamed.ok) throw nameTaken();
        await audit(call, 'rename', profileId, { from: profile.name, to: name });
      }
      if (note !== undefined && noteOf(note) !== profile.note) {
        await setProviderProfileNote(trx, ctx, { profileId, note: noteOf(note) });
        await audit(call, 'change_note', profileId, { from: profile.note, to: noteOf(note) });
      }
      return detailOf(call, profileId);
    }),
  );

  app.post(
    '/provider-profiles/:profileId/versions',
    tenant(async (call) => {
      const { trx, ctx, now } = call;
      requirePermission(call, 'provider.manage');
      const profileId = profileIdOf(call);
      const input = parse(CreateProviderProfileVersion, call.request.body);
      await lockProviderProfile(trx, ctx, profileId);
      const [latest] = await versionsOf(call, profileId);
      if (!latest) throw notFound('provider profile');
      requireKind(latest.kind);
      const credentials = input.credentials && parseCredentials(latest.kind, input.credentials);
      const version = await addProviderProfileVersion(trx, ctx, {
        profileId,
        config: input.config ? parseConfig(latest.kind, input.config) : latest.config,
        credentialSecretId: credentials
          ? await putProviderCredentials(secrets, trx, ctx, { name: latest.name, values: credentials })
          : latest.credentialSecretId,
        now,
      });
      const changed = { config: input.config !== undefined, credentials: input.credentials !== undefined };
      await audit(call, 'add_version', profileId, { version, ...changed });
      call.reply.code(201);
      return detailOf(call, profileId);
    }),
  );

  // No transaction stays open while the provider answers, so this runs one before and one after.
  app.post('/provider-profiles/:profileId/validate', async (request, reply) => {
    const { profile, credentials } = await runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, 'provider.manage');
      const chosen = await chooseVersion(call);
      requireKind(chosen.kind);
      const use = { purpose: 'provider.validate', userId: call.ctx.userId };
      try {
        const values = await resolveProviderCredentials(secrets, call.trx, call.ctx, chosen, use);
        return { profile: chosen, credentials: values };
      } catch (error) {
        if (!(error instanceof SecretUnavailableError)) throw error;
        return { profile: chosen, credentials: error };
      }
    });
    const result =
      credentials instanceof SecretUnavailableError
        ? { problems: [`The stored credentials cannot be used: ${credentials.message}`] }
        : await check(profile, credentials);
    return runInTenant(deps, request, reply, async (call) => {
      requirePermission(call, 'provider.manage');
      const { trx, ctx, now } = call;
      await recordProfileCheck(trx, ctx, { versionId: profile.versionId, ...result, now });
      const failed = result.problems.length > 0;
      const detail = { version: profile.version, problems: result.problems.length };
      await audit(call, 'validate', profile.id, detail, failed);
      return detailOf(call, profile.id);
    });
  });

  app.post(
    '/provider-profiles/:profileId/enable',
    tenant(async (call) => {
      const { trx, ctx } = call;
      requirePermission(call, 'provider.manage');
      const profileId = profileIdOf(call);
      await lockProviderProfile(trx, ctx, profileId);
      const { kind, version, credentialSecretId: secretId, ...chosen } = await chooseVersion(call);
      requireKind(kind);
      if (profileState(chosen) !== 'valid') {
        throw new ApiError('conflict', `version ${String(version)} has not passed validation`);
      }
      await enableProviderProfile(trx, ctx, { profileId, version });
      if (secretId !== null) {
        const change = { profileId, version, secretId };
        for (const replaced of await shareCredentialWithEarlierVersions(trx, ctx, change)) {
          await secrets.revoke(trx, ctx, replaced);
          await audit(call, 'rotate_credentials', profileId, { version });
        }
      }
      await audit(call, 'enable', profileId, { version });
      return detailOf(call, profileId);
    }),
  );

  app.post(
    '/provider-profiles/:profileId/disable',
    tenant(async (call) => {
      requirePermission(call, 'provider.manage');
      const profileId = profileIdOf(call);
      const [profile] = await versionsOf(call, profileId);
      if (!profile) throw notFound('provider profile');
      if (!profile.disabled) {
        await disableProviderProfile(call.trx, call.ctx, { profileId, now: call.now });
        await audit(call, 'disable', profileId, { version: profile.currentVersion });
      }
      return detailOf(call, profileId);
    }),
  );

  const revokeAll = async ({ trx, ctx }: TenantCall, secretIds: readonly string[]) => {
    for (const secretId of secretIds) await secrets.revoke(trx, ctx, secretId);
  };

  app.delete(
    '/provider-profiles/:profileId',
    tenant(async (call): Promise<ProfileDeletion> => {
      const { trx, ctx, now } = call;
      requirePermission(call, 'provider.manage');
      const profileId = profileIdOf(call);
      // Nothing can start to refer to the profile from here on.
      await lockSettings(trx);
      await lockProviderProfileForRemoval(trx, ctx, profileId);
      const [profile] = await versionsOf(call, profileId);
      if (!profile) throw notFound('provider profile');
      const facts = await getRemovalFacts(trx, ctx, profileId);
      const decision = decideRemoval(facts);
      if (decision.do === 'refuse') throw new ApiError('conflict', stillNeeded(decision.blockers, facts));
      if (decision.do === 'erase') await revokeAll(call, await eraseProviderProfile(trx, ctx, profileId));
      else if (decision.do === 'remove') {
        await revokeAll(call, await finishProfileRemoval(trx, ctx, { profileId, now }));
      } else await beginProfileRemoval(trx, ctx, { profileId, now });
      const state = decision.do === 'drain' ? 'removing' : 'removed';
      await audit(call, 'delete', profileId, { kind: profile.kind, name: profile.name, state });
      return { state };
    }),
  );

  /** Gives up on the cleanup. Machines may remain at the provider. */
  app.post(
    '/provider-profiles/:profileId/remove-now',
    tenant(async (call): Promise<ProfileDeletion> => {
      const { trx, ctx, now } = call;
      requirePermission(call, 'provider.manage');
      const profileId = profileIdOf(call);
      if (!(await lockProviderProfileForRemoval(trx, ctx, profileId))) throw notFound('provider profile');
      const [profile] = (await getRemovingProfile(trx, ctx, profileId))?.versions ?? [];
      if (!profile) throw new ApiError('conflict', 'delete the provider profile first');
      await revokeAll(call, await finishProfileRemoval(trx, ctx, { profileId, now }));
      await audit(call, 'force_remove', profileId, { kind: profile.kind, name: profile.name });
      return { state: 'removed' };
    }),
  );
}

/** An empty one is none. */
const noteOf = (note: string | null | undefined): string | null => (note === '' ? null : (note ?? null));

const nameTaken = () => new ApiError('conflict', 'a provider profile with this name already exists');

const counted = (count: number, one: string): string => `${String(count)} ${one}${count === 1 ? '' : 's'}`;
const quoted = (names: readonly string[]): string => names.map((name) => `"${name}"`).join(', ');

const IN_THE_WAY: Record<RemovalBlocker, (facts: RemovalFacts) => string> = {
  machines: ({ liveMachines }) =>
    `${counted(liveMachines, 'machine')} not destroyed yet, paused ones included`,
  turns: ({ openTurns }) => `${counted(openTurns, 'turn')} queued or running`,
  webhooks: ({ webhooks }) => `webhooks: ${quoted(webhooks)}`,
  settings: ({ settings }) => `settings: ${settings.join(', ')}`,
};
const stillNeeded = (blockers: readonly RemovalBlocker[], facts: RemovalFacts): string =>
  `the provider profile is still in use (${blockers.map((what) => IN_THE_WAY[what](facts)).join('; ')})`;

const LOCAL_IN_PRODUCTION = 'the local provider does not isolate sessions and only runs in development';

/** As the database writes it, because the audit log keeps it as text. */
const profileIdOf = (call: TenantCall): string =>
  parse(ProfileParams, call.request.params).profileId.toLowerCase();

/** Newest first. */
const versionsOf = ({ trx, ctx }: TenantCall, profileId: string): Promise<ProviderProfile[]> =>
  listProviderProfileVersions(trx, ctx, profileId);

/** The version named in the body, or the latest. */
async function chooseVersion(call: TenantCall): Promise<ProviderProfile> {
  const { version } = parse(SelectProfileVersion, call.request.body ?? {});
  const versions = await versionsOf(call, profileIdOf(call));
  if (versions.length === 0) throw notFound('provider profile');
  const chosen = version === undefined ? versions[0] : versions.find((other) => other.version === version);
  if (!chosen) throw notFound('provider profile version');
  return chosen;
}

const validationOf = (profile: ProviderProfile): ProfileValidation => ({
  state: profileState(profile),
  checkedAt: profile.checkedAt?.toISOString() ?? null,
  problems: profile.problems,
});

const CONFIGS = {
  local: LocalProviderConfig,
  daytona: DaytonaProviderConfig,
  'aws-ec2': AwsEc2ProviderConfig,
  railway: RailwayProviderConfig,
};
const CREDENTIALS = {
  daytona: z.object({ credentials: DaytonaProviderCredentials }),
  'aws-ec2': z.object({ credentials: AwsEc2ProviderCredentials }),
  railway: z.object({ credentials: RailwayProviderCredentials }),
};

const parseConfig = (kind: ComputeKind, config: Record<string, unknown>): JsonObject =>
  present(parse(CONFIGS[kind], config));

function parseCredentials(kind: ComputeKind, credentials: Record<string, unknown>): ProviderCredentialValues {
  if (kind === 'local') throw new ApiError('validation_failed', 'the local provider takes no credentials');
  return present(parse(CREDENTIALS[kind], { credentials }).credentials);
}

/** Without the fields that were left out. */
const present = <T>(values: Readonly<Record<string, T | undefined>>): Record<string, T> =>
  Object.fromEntries(Object.entries(values).filter((entry): entry is [string, T] => entry[1] !== undefined));

/** Providers have no reason to repeat a credential in an error. This is for the day one does. */
const withoutValues = (text: string, credentials: ProviderCredentialValues): string =>
  Object.values(credentials).reduce((shown, value) => shown.replaceAll(value, '[redacted]'), text);
