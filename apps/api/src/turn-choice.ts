import type {
  AgentChoice,
  HarnessKind,
  HarnessModelsView,
  ModelCatalogue,
  PermissionMode,
  Session,
  StoredSessionEvent,
  ToolEffect,
  ToolRule,
  TurnChange,
  TurnChoice,
} from '@yoke/contracts';
import { appendEvent, updateSession } from '@yoke/db';
import {
  builtinEffectIn,
  changedChoice,
  checkChoice,
  checkMode,
  heldSetting,
  modeForTurn,
  modelForTurn,
  type ModelPolicy,
  modelPolicy,
  type ModelProblem,
  type ModePolicy,
  modePolicy,
  type ModeProblem,
  type ResolvedSettings,
  sameChoice,
  viewModels,
  viewModes,
} from '@yoke/domain';
import { getHarnessAdapter } from '@yoke/harness-adapters';
import { appendUserAction } from './audit.ts';
import type { ApiConfig } from './config.ts';
import { ApiError, notFound } from './http/errors.ts';
import type { Action } from './http/tenant.ts';
import { offerImages } from './images.ts';

/** What a harness offers, and what the settings make of it. */
interface Offer {
  catalogue: ModelCatalogue;
  models: ModelPolicy;
  modes: ModePolicy;
}

function offerOf(settings: ResolvedSettings, harness: HarnessKind, session?: Session): Offer {
  const adapter = getHarnessAdapter(harness);
  return {
    catalogue: adapter.models(),
    models: modelPolicy(settings, harness),
    modes: modePolicy(settings, adapter.capabilities().permissionModes, session && builtinOf(session)),
  };
}

/** The rule for built-in tools that a session keeps from when it was created. */
const builtinOf = ({
  effective,
}: Session): { value: ToolEffect; source: ModePolicy['builtin']['source'] } => ({
  value: heldSetting(effective, 'tools.builtinEffect'),
  source: effective.settings?.['tools.builtinEffect']?.source ?? 'platform',
});

/** The models and modes of a harness as somebody may use them in a new session. */
export function viewHarness(settings: ResolvedSettings, harness: HarnessKind): HarnessModelsView {
  const { catalogue, models, modes } = offerOf(settings, harness);
  const { liveApproval, background, compaction } = getHarnessAdapter(harness).capabilities();
  return {
    ...viewModels(catalogue, models),
    ...viewModes(modes),
    liveApproval,
    images: offerImages(settings, harness),
    background,
    compaction,
  };
}

const choiceOf = ({ model, reasoningEffort, permissionMode }: TurnChange): TurnChoice => ({
  model: model ?? null,
  reasoningEffort: reasoningEffort ?? null,
  permissionMode: permissionMode ?? null,
});

type Problem = ModelProblem | ModeProblem;
const refusal = ({ code, message, setting, scope }: Problem): ApiError =>
  new ApiError(code, message, setting && { details: { setting, scope } });

/** What a session chooses after `change`. Refuses what the settings or the harness do not allow. */
export function chooseForTurns(
  settings: ResolvedSettings,
  harness: HarnessKind,
  change: TurnChange,
  /** Left out for one that is about to be created. */
  session?: Session,
): TurnChoice {
  const before = choiceOf(session ?? {});
  const { catalogue, models, modes } = offerOf(settings, harness, session);
  const { permissionMode = before.permissionMode, ...model } = change;
  let choice = { ...before, permissionMode };
  if (model.model !== undefined || model.reasoningEffort !== undefined) {
    choice = { ...choice, ...changedChoice(catalogue, before, model) };
    const problem = checkChoice(catalogue, models, choice);
    if (problem) throw refusal(problem);
  }
  const problem = change.permissionMode === undefined ? null : checkMode(modes, permissionMode);
  if (problem) throw refusal(problem);
  return choice;
}

/** Why something of a choice was given up. */
export interface Dropped {
  model: ModelProblem | null;
  mode: ModeProblem | null;
}
export interface ResolvedChoice {
  /** What the turn is started with. */
  used: TurnChoice;
  /** What is left of the choice of the session. */
  kept: TurnChoice;
  dropped: Dropped;
}

/** What a turn that is queued now is started with, and what is left of the choice behind it. */
export function resolveForTurn(
  settings: ResolvedSettings,
  harness: HarnessKind,
  choice: TurnChoice,
  session?: Session,
): ResolvedChoice {
  const { catalogue, models, modes } = offerOf(settings, harness, session);
  const model = modelForTurn(catalogue, models, choice);
  if (!model.ok) throw refusal(model.error);
  const mode = modeForTurn(modes, choice.permissionMode);
  if (!mode.ok) throw refusal(mode.error);
  return {
    used: { ...model.value.used, permissionMode: mode.value.used },
    kept: { ...model.value.kept, permissionMode: mode.value.kept },
    dropped: { model: model.value.dropped, mode: mode.value.dropped },
  };
}

type Changed = Extract<StoredSessionEvent, { type: 'session.model_changed' | 'session.mode_changed' }>;

/** Stores another choice of a locked session, for its next turns, and tells everybody who watches. */
export async function applyChoice(
  { trx, ctx, now }: Action,
  session: Session,
  choice: TurnChoice,
  dropped: Partial<Dropped> = {},
): Promise<Session> {
  const before = choiceOf(session);
  const changes: { event: Changed; action: string; problem: Problem | null | undefined }[] = [];
  if (!sameChoice(choice, before)) {
    const { model, reasoningEffort } = choice;
    const previous = { model: before.model, reasoningEffort: before.reasoningEffort };
    const reason = dropped.model ? 'not_allowed' : 'user';
    changes.push({
      event: { v: 1, type: 'session.model_changed', model, reasoningEffort, previous, reason },
      action: 'session.model',
      problem: dropped.model,
    });
  }
  if (choice.permissionMode !== before.permissionMode) {
    const { permissionMode } = choice;
    const reason = dropped.mode ? 'not_allowed' : 'user';
    changes.push({
      event: { v: 1, type: 'session.mode_changed', permissionMode, previous: before.permissionMode, reason },
      action: 'session.permission_mode',
      problem: dropped.mode,
    });
  }
  if (changes.length === 0) return session;

  const updated = await updateSession(trx, ctx, session.id, choice);
  if (!updated) throw notFound('session');
  for (const { event, action, problem } of changes) {
    await appendEvent(trx, ctx, { sessionId: session.id, event });
    const { v: _version, type: _type, ...detail } = event;
    await appendUserAction(
      trx,
      {
        ...ctx,
        action,
        target: { type: 'session', id: session.id },
        detail: { ...detail, ...(problem?.setting && { setting: problem.setting }) },
      },
      now,
    );
  }
  await appendEvent(trx, ctx, {
    sessionId: session.id,
    event: { v: 1, type: 'session.updated', session: updated },
  });
  return updated;
}

/** Turns from before there were modes asked. */
export const modeOf = ({ permissionMode }: { permissionMode: PermissionMode | null }): PermissionMode =>
  permissionMode ?? 'ask';

/**
 * The gateway decides about connector tools and asks for approvals itself. The harness must neither
 * ask a second time nor deny: refused calls have to reach the gateway, which tells the user why.
 */
export const GATEWAY_TOOL_RULE: ToolRule = { server: 'yoke', tool: '*', effect: 'allow' };

/** What the agent uses for a message, as it was decided when that was sent, and the rules that follow from it. */
export function choiceForAgent(
  { YOKE_DEV_TOOL_RULES }: Pick<ApiConfig, 'YOKE_DEV_TOOL_RULES'>,
  { effective }: Session,
  turn: TurnChoice,
): AgentChoice {
  const { model, reasoningEffort } = turn;
  const permissionMode = modeOf(turn);
  const effect = builtinEffectIn(permissionMode, heldSetting(effective, 'tools.builtinEffect'));
  const toolRules = YOKE_DEV_TOOL_RULES ?? [{ server: '*', tool: '*', effect }];
  return { model, reasoningEffort, permissionMode, toolRules };
}
