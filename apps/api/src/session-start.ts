import {
  compactCommand,
  type CreateSession,
  type HarnessKind,
  type MessageAbout,
  type PostMessage,
  type PostMessageAccepted,
  type Session,
  type SessionDefaults,
  type TurnChoice,
} from '@yoke/contracts';
import {
  appendEvent,
  createSession,
  getActivity,
  getJoinedChoice,
  getProject,
  getProviderProfile,
  getTurn,
  getTurnInput,
  hurryTurn,
  listProviderProfiles,
  listUnfinishedTurns,
  newId,
  type NewSessionRepository,
  postMessage,
  type ProviderProfile,
  raiseEvent,
  shareProviderProfile,
} from '@yoke/db';
import {
  defaultProfile,
  isLiveMachine,
  isSameChoice,
  isTurnActive,
  profileProblem,
  type ProfileWish,
  reachesProject,
  type ResolvedSettings,
  resolveSettings,
} from '@yoke/domain';
import { appendUserAction } from './audit.ts';
import type { ApiConfig } from './config.ts';
import type { ApiDependencies } from './dependencies.ts';
import { grantConnectors } from './connectors.ts';
import { requireCostBudget } from './cost-budgets.ts';
import { chooseAccount } from './harness-accounts.ts';
import { chooseRepositories } from './git-repositories.ts';
import { ApiError, notFound } from './http/errors.ts';
import { requireCompaction } from './compaction.ts';
import { chooseImages } from './images.ts';
import { type Action, requirePermission, triggerOf } from './http/tenant.ts';
import { chooseSecretBindings } from './secret-bindings.ts';
import { grantDefaultPlugins, grantPlugins } from './plugins.ts';
import { grantDefaultSkills, grantSkills } from './skills.ts';
import { applyChoice, chooseForTurns, resolveForTurn } from './turn-choice.ts';
import {
  loadSettings,
  refusedBy,
  requireBudget,
  requireCapacity,
  requireHarness,
  sessionSettings,
  settingLayers,
  type SettingsConfig,
  withLoginSettings,
  withSessionLimits,
} from './settings.ts';

const TITLE_LENGTH = 80;

/** The first line of the message. One without text is called after its first image. */
function titleFrom(message = '', image = ''): string {
  const title =
    (message.trim() === '' ? image : message).trim().split('\n', 1)[0]?.slice(0, TITLE_LENGTH).trim() ?? '';
  return title === '' ? 'New chat' : title;
}

/** What a profile must be able to do for a session. */
const wishOf = (
  config: Pick<ApiConfig, 'YOKE_ENV'>,
  { projectId, harness }: { projectId?: string | undefined; harness: HarnessKind },
): ProfileWish => ({ projectId, harness, allowProcessIsolation: config.YOKE_ENV === 'development' });

const profileRules = (settings: ResolvedSettings) => ({
  allowedIds: settings['provider.allowedProfileIds'].value,
  defaultId: settings['provider.defaultProfileId'].value,
});

/** What sessions of a project may use, and which profile each harness gets without a choice. */
export function providerDefaults(
  config: Pick<ApiConfig, 'YOKE_ENV'>,
  settings: ResolvedSettings,
  profiles: readonly ProviderProfile[],
  projectId: string | undefined,
): SessionDefaults['provider'] {
  const rules = profileRules(settings);
  const defaults = settings['harness.enabled'].value.map((harness) => {
    const chosen = defaultProfile(profiles, wishOf(config, { projectId, harness }), rules);
    return [harness, chosen.ok ? chosen.value.id : null];
  });
  return {
    allowedProfileIds: rules.allowedIds,
    defaultProfileIds: Object.fromEntries(defaults) as SessionDefaults['provider']['defaultProfileIds'],
  };
}

const NO_DEFAULT = {
  none: 'no enabled provider profile can run this session',
  several: 'several provider profiles can run this session; name one, or set a default in the settings',
};

async function chooseProfile(
  { trx, ctx }: Action,
  config: ApiConfig,
  settings: ResolvedSettings,
  input: CreateSession,
): Promise<ProviderProfile> {
  const wish = wishOf(config, input);
  const rules = profileRules(settings);
  if (input.providerProfileId === undefined) {
    const chosen = defaultProfile(await listProviderProfiles(trx, ctx), wish, rules);
    if (chosen.ok) return chosen.value;
    throw new ApiError('provider_incompatible', NO_DEFAULT[chosen.error]);
  }
  const profile = await getProviderProfile(trx, ctx, input.providerProfileId);
  if (!profile) throw notFound('provider profile');
  requireProfile(config, settings, profile, input);
  return profile;
}

/** Refuses a profile that the settings do not allow, or that cannot run such a session. */
export function requireProfile(
  config: Pick<ApiConfig, 'YOKE_ENV'>,
  settings: ResolvedSettings,
  profile: ProviderProfile,
  session: { projectId?: string | undefined; harness: HarnessKind },
): void {
  const rules = profileRules(settings);
  if (rules.allowedIds.length > 0 && !rules.allowedIds.includes(profile.id)) {
    const rule = settings['provider.allowedProfileIds'];
    const message = `the provider profile "${profile.name}" is not allowed here`;
    throw refusedBy('not_allowed_by_policy', message, 'provider.allowedProfileIds', rule);
  }
  const problem = profileProblem(profile, wishOf(config, session));
  if (problem !== null) throw new ApiError('provider_incompatible', problem);
}

const nameOf = ({ host, fullName }: NewSessionRepository) => `${host}/${fullName}`;

type StartDeps = Pick<ApiDependencies, 'config' | 'attachments'>;

/**
 * The only way to a new session, whoever asks: the dashboard, an API token, a webhook or the MCP
 * endpoint. So the same rules hold for all of them. Call `stayMember` before it.
 */
export async function startSession(
  call: Action,
  { config, attachments: store }: StartDeps,
  input: CreateSession,
): Promise<{ session: Session; first: PostMessageAccepted | null }> {
  const { trx, ctx, now } = call;
  requirePermission(call, 'session.create');
  if (!reachesProject(ctx, input.projectId) || !(await getProject(trx, ctx, input.projectId))) {
    throw notFound('project');
  }
  const layers = await settingLayers(trx, ctx, config, { projectId: input.projectId, userId: ctx.userId });
  const settings = resolveSettings(withSessionLimits(layers, input));
  requireHarness(settings, input.harness);
  const choice = chooseForTurns(settings, input.harness, input);
  const profile = await chooseProfile(call, config, settings, input);
  const repositories = await chooseRepositories(call, config, settings, input);
  await requireCapacity(trx, ctx, settings, { ownerUserId: ctx.userId, now });
  // After everything that can refuse for another reason, so that a refusal does not wait for a pool.
  const account = await chooseAccount(call, withLoginSettings(config, settings), input);
  const { attachmentIds: ids = [], firstMessage } = input;
  const starts = firstMessage !== undefined || ids.length > 0;
  if (starts) {
    const payer = { projectId: input.projectId, ownerUserId: ctx.userId };
    await requireCostBudget(trx, ctx, settings, { ...payer, accountId: account?.id, now });
  }
  const firstTurn = starts ? resolveForTurn(settings, input.harness, choice).used : undefined;
  const images = await chooseImages(call, store, settings, {
    ...{ ids, harness: input.harness, model: firstTurn?.model ?? null },
  });
  // It may have been deleted since it was chosen. From here on it cannot be.
  if (!(await shareProviderProfile(trx, ctx, profile.id))) throw notFound('provider profile');
  const { session, first } = await createSession(trx, ctx, {
    projectId: input.projectId,
    providerProfileId: profile.id,
    providerProfileVersionId: profile.versionId,
    harness: input.harness,
    harnessAccountId: account?.id ?? null,
    harnessAccountPoolId: account ? (input.harnessAccountPoolId ?? null) : null,
    title: input.title ?? titleFrom(firstMessage, images[0]?.name),
    repositories,
    effective: sessionSettings(settings),
    trigger: triggerOf(ctx),
    requestId: call.requestId,
    now,
    choice,
    ...(firstTurn && { firstMessage: firstMessage ?? '', firstTurn, attachments: images }),
  });
  await raiseEvent(trx, ctx, {
    eventId: newId(),
    type: 'session.created',
    sessionId: session.id,
    describe: () => Promise.resolve({}),
  });
  const connectorIds = input.connectorIds ?? [];
  if (connectorIds.length > 0) await grantConnectors(call, config, session.id, connectorIds);
  if (input.skillIds === undefined) await grantDefaultSkills(call, settings, session);
  else if (input.skillIds.length > 0) await grantSkills(call, settings, session, input.skillIds);
  if (input.pluginIds === undefined) await grantDefaultPlugins(call, settings, session);
  else if (input.pluginIds.length > 0) await grantPlugins(call, settings, session, input.pluginIds);
  const { secretBindingIds: bindingIds = [], leftOutSecretBindingIds: leftOutBindingIds = [] } = input;
  if (bindingIds.length + leftOutBindingIds.length > 0) {
    await chooseSecretBindings(call, session, { bindingIds, leftOutBindingIds });
  }
  const message = first && (await getTurnInput(trx, ctx, first.turnId));
  if (message) {
    const event = { v: 1, type: 'message.created', message } as const;
    await appendEvent(trx, ctx, { sessionId: session.id, event });
  }
  await appendUserAction(
    trx,
    {
      ...ctx,
      action: 'session.create',
      target: { type: 'session', id: session.id },
      detail: {
        projectId: session.projectId,
        harness: session.harness,
        harnessAccountId: account?.id ?? null,
        ...choice,
        ...(session.harnessAccountPoolId && { harnessAccountPoolId: session.harnessAccountPoolId }),
        providerProfileId: profile.id,
        providerProfileVersion: profile.version,
        ...(repositories[0] && {
          repository: nameOf(repositories[0]),
          gitAccountId: repositories[0].accountId,
        }),
        ...(repositories.length > 1 && { repositories: repositories.map(nameOf) }),
      },
    },
    now,
  );
  return { session, first };
}

/** Another turn, and with it another machine when the session has none now, or its paused one again. */
async function requireTurnAllowed(
  { trx, ctx, now }: Action,
  config: SettingsConfig,
  session: Session,
): Promise<ResolvedSettings> {
  const whose = { projectId: session.projectId, userId: session.ownerUserId };
  const settings = await loadSettings(trx, ctx, config, whose);
  requireHarness(settings, session.harness);
  await requireCostBudget(trx, ctx, settings, { ...session, accountId: session.harnessAccountId, now });
  if (session.machine && isLiveMachine(session.machine.status)) {
    // It has its place already, but a paused machine used no hours.
    if (['pausing', 'paused'].includes(session.machine.status)) await requireBudget(trx, ctx, settings, now);
    return settings;
  }
  const { ownerUserId, id: sessionId } = session;
  await requireCapacity(trx, ctx, settings, { ownerUserId, sessionId, now });
  return settings;
}

/** Adds a message, and with it a turn, to a session from `writableSession`. For everybody, as above. */
export async function sendMessage(
  call: Action,
  { config, attachments: store }: StartDeps,
  session: Session,
  { body, attachmentIds: ids, about, sendNow = false, ...change }: PostMessage,
): Promise<PostMessageAccepted> {
  const { trx, ctx, now } = call;
  if (session.status !== 'open') {
    throw new ApiError('session_closed', 'the session is archived; reopen it to continue');
  }
  requireCompaction(session.harness, { body, attachmentIds: ids, about });
  const settings = await requireTurnAllowed(call, config, session);
  const choice = chooseForTurns(settings, session.harness, change, session);
  const changed = await applyChoice(call, session, choice);
  // The settings may have changed since the session chose.
  const { used, kept, dropped } = resolveForTurn(settings, session.harness, choice, session);
  await applyChoice(call, changed, kept, dropped);
  const { id: sessionId, harness } = session;
  const attachments = await chooseImages(call, store, settings, {
    ...{ ids, harness, model: used.model, sessionId },
  });
  const input = {
    ...{ sessionId, body, attachments, uses: used },
    ...{ trigger: triggerOf(ctx), requestId: call.requestId, now },
    about: about && (await knownActivity(call, sessionId, about)),
  };
  const { message, turnId } = await postMessage(trx, ctx, input);
  await appendEvent(trx, ctx, {
    sessionId: session.id,
    event: { v: 1, type: 'message.created', message },
  });
  // It has a turn of its own: the agent cannot shorten what it is working with.
  if (sendNow && !compactCommand(body)) await hurry(call, { sessionId, turnId, choice: used });
  return { messageId: message.id, turnId };
}

/** Lets the agent read a message in the turn that runs, if it can do that (ADR 0051). */
async function hurry(
  { trx, ctx, now }: Action,
  { sessionId, turnId, choice }: { sessionId: string; turnId: string; choice: TurnChoice },
): Promise<void> {
  const active = (await listUnfinishedTurns(trx, ctx, sessionId)).find(({ status }) => isTurnActive(status));
  if (!active || !isSameChoice(choice, (await getJoinedChoice(trx, ctx, active.id)) ?? active)) return;
  await hurryTurn(trx, ctx, { turnId, now });
  await appendEvent(trx, ctx, { sessionId, event: { v: 1, type: 'turn.hurried', turnId } });
}

/** What a message is about, with its name for people. */
async function knownActivity(
  { trx, ctx }: Action,
  sessionId: string,
  { turnId, activityId }: MessageAbout,
): Promise<MessageAbout> {
  const turn = await getTurn(trx, ctx, turnId);
  const activity = await getActivity(trx, ctx, { turnId, id: activityId });
  if (turn?.sessionId !== sessionId || !activity) throw notFound('activity');
  return { turnId, activityId, title: activity.title.slice(0, 200) };
}
