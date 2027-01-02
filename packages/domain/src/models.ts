import {
  type ErrorCode,
  type HarnessKind,
  type HarnessModel,
  type HarnessModelsView,
  type ModelCatalogue,
  type ModelChange,
  type ModelChoice,
  type ReasoningEffort,
  ReasoningEffort as Efforts,
  type SettingKey,
  type SettingScope,
} from '@yoke/contracts';
import { err, ok, type Result } from './result.ts';
import type { Resolved, ResolvedSettings } from './settings.ts';

/** What the settings say about the models of one harness. */
export interface ModelPolicy {
  harness: HarnessKind;
  model: Resolved<string | null>;
  effort: Resolved<ReasoningEffort | null>;
  /** Empty: all of them. */
  allowed: Resolved<string[]>;
  custom: Resolved<boolean>;
}

export const modelPolicy = (settings: ResolvedSettings, harness: HarnessKind): ModelPolicy => ({
  harness,
  model: settings[`model.${harness}.default`],
  effort: settings[`model.${harness}.effort`],
  allowed: settings[`model.${harness}.allowed`],
  custom: settings['model.allowCustom'],
});

/** Why a choice cannot be used. `code` is the error of a request that asks for it. */
export interface ModelProblem {
  code: Extract<ErrorCode, 'model_not_available' | 'not_allowed_by_policy' | 'setting_locked'>;
  message: string;
  /** The setting that is in the way, and the scope that decided it. */
  setting?: SettingKey;
  scope?: SettingScope;
}

const find = ({ models }: ModelCatalogue, id: string | null) => models.find((model) => model.id === id);

/** The efforts that a model has. Of one that nobody described, all that its harness knows. */
export function effortsOf(catalogue: ModelCatalogue, model: string | null): ReasoningEffort[] {
  const known = model === null ? catalogue.models.find(({ isDefault }) => isDefault) : find(catalogue, model);
  if (known) return known.efforts;
  const { models } = catalogue;
  return Efforts.options.filter((effort) =>
    // Which one the harness takes is not known: only what works with each of them is safe.
    model === null && models.length > 0
      ? models.every(({ efforts }) => efforts.includes(effort))
      : models.some(({ efforts }) => efforts.includes(effort)),
  );
}

/**
 * Whether a model of a harness that can take images takes them. Of one that nobody described, that is
 * the harness's to say: it is not refused here. The same goes for a default that is not known.
 */
export function acceptsImages(catalogue: ModelCatalogue, model: string | null): boolean {
  const known = model === null ? catalogue.models.find(({ isDefault }) => isDefault) : find(catalogue, model);
  return known?.acceptsImages ?? true;
}

const key = <Name extends 'default' | 'effort' | 'allowed'>(harness: HarnessKind, name: Name) =>
  `model.${harness}.${name}` as const;

/** Whether the settings allow a model at all, whatever the default is. */
function forbidden(catalogue: ModelCatalogue, policy: ModelPolicy, model: string): ModelProblem | null {
  if (!policy.custom.value && !find(catalogue, model)) {
    return {
      code: 'not_allowed_by_policy',
      message: `“${model}” is not a model of the list, and others are not allowed`,
      setting: 'model.allowCustom',
      scope: policy.custom.source,
    };
  }
  const { value: allowed, source } = policy.allowed;
  if (allowed.length === 0 || allowed.includes(model)) return null;
  return {
    code: 'not_allowed_by_policy',
    message: `the model “${model}” is not allowed here`,
    setting: key(policy.harness, 'allowed'),
    scope: source,
  };
}

/**
 * The model of a session that chooses none. The list of allowed models is stronger than a default that
 * is not on it. Null: the harness decides, which only happens when every model is allowed.
 */
function defaultModel(catalogue: ModelCatalogue, policy: ModelPolicy): Result<string | null, ModelProblem> {
  const { value } = policy.model;
  if (value !== null && !forbidden(catalogue, policy, value)) return ok(value);
  const { value: allowed, source } = policy.allowed;
  if (allowed.length === 0) return ok(null);
  const own = catalogue.models.find(({ isDefault }) => isDefault)?.id;
  const usable = [...(own === undefined ? [] : [own]), ...allowed].find(
    (model) => !forbidden(catalogue, policy, model),
  );
  if (usable !== undefined) return ok(usable);
  return err({
    code: 'not_allowed_by_policy',
    message: 'the settings leave no model that could be used',
    setting: key(policy.harness, 'allowed'),
    scope: source,
  });
}

function modelProblem(
  catalogue: ModelCatalogue,
  policy: ModelPolicy,
  model: string | null,
): ModelProblem | null {
  if (model === null) return null;
  if (catalogue.models.length === 0) {
    return { code: 'model_not_available', message: `${policy.harness} has no choice of models` };
  }
  const problem = forbidden(catalogue, policy, model);
  if (problem) return problem;
  const { lockedBy } = policy.model;
  const standard = defaultModel(catalogue, policy);
  if (!lockedBy || (standard.ok && standard.value === model)) return null;
  return {
    code: 'setting_locked',
    message: `the model is locked at ${lockedBy} scope`,
    setting: key(policy.harness, 'default'),
    scope: lockedBy,
  };
}

function effortProblem(
  catalogue: ModelCatalogue,
  policy: ModelPolicy,
  model: string | null,
  effort: ReasoningEffort | null,
): ModelProblem | null {
  if (effort === null) return null;
  if (!effortsOf(catalogue, model).includes(effort)) {
    const name = model === null ? 'the default model' : `the model “${model}”`;
    return { code: 'model_not_available', message: `${name} has no reasoning effort “${effort}”` };
  }
  const { lockedBy, value } = policy.effort;
  if (!lockedBy || value === effort) return null;
  return {
    code: 'setting_locked',
    message: `the reasoning effort is locked at ${lockedBy} scope`,
    setting: key(policy.harness, 'effort'),
    scope: lockedBy,
  };
}

/** What a session chooses after a request. An effort that a new model does not have is given up. */
export function changedChoice(
  catalogue: ModelCatalogue,
  current: ModelChoice,
  change: ModelChange,
): ModelChoice {
  const model = change.model === undefined ? current.model : change.model;
  if (change.reasoningEffort !== undefined) return { model, reasoningEffort: change.reasoningEffort };
  const kept =
    model === current.model ||
    (current.reasoningEffort !== null && effortsOf(catalogue, model).includes(current.reasoningEffort));
  return { model, reasoningEffort: kept ? current.reasoningEffort : null };
}

export const sameChoice = (a: ModelChoice, b: ModelChoice): boolean =>
  a.model === b.model && a.reasoningEffort === b.reasoningEffort;

/** Checks what somebody asks for. Null in a choice is always allowed: it follows the settings. */
export function checkChoice(
  catalogue: ModelCatalogue,
  policy: ModelPolicy,
  choice: ModelChoice,
): ModelProblem | null {
  const problem = modelProblem(catalogue, policy, choice.model);
  if (problem) return problem;
  const standard = defaultModel(catalogue, policy);
  const model = choice.model ?? (standard.ok ? standard.value : null);
  return effortProblem(catalogue, policy, model, choice.reasoningEffort);
}

export interface TurnModel {
  /** What the turn is started with. */
  used: ModelChoice;
  /** What is left of the choice of the session. */
  kept: ModelChoice;
  /** Why something of it was given up. */
  dropped: ModelProblem | null;
}

/**
 * What the next turn uses. Settings may have changed since the session made its choice: what they do not
 * allow any more is given up for the default. An error means that they allow nothing at all.
 */
export function modelForTurn(
  catalogue: ModelCatalogue,
  policy: ModelPolicy,
  choice: ModelChoice,
): Result<TurnModel, ModelProblem> {
  const noModel = modelProblem(catalogue, policy, choice.model);
  const chosen = noModel ? null : choice.model;
  const standard = defaultModel(catalogue, policy);
  if (chosen === null && !standard.ok) return standard;
  const model = chosen ?? (standard.ok ? standard.value : null);

  const noEffort = effortProblem(catalogue, policy, model, choice.reasoningEffort);
  const effort = noEffort ? null : choice.reasoningEffort;
  const { value } = policy.effort;
  const usual = value !== null && effortsOf(catalogue, model).includes(value) ? value : null;
  return ok({
    used: { model, reasoningEffort: effort ?? usual },
    kept: { model: chosen, reasoningEffort: effort },
    dropped: noModel ?? noEffort,
  });
}

/** The catalogue as somebody may use it, for a client that lets them choose. */
export function viewModels(
  catalogue: ModelCatalogue,
  policy: ModelPolicy,
): Omit<
  HarnessModelsView,
  'modes' | 'defaultMode' | 'liveApproval' | 'images' | 'background' | 'compaction'
> {
  const { models } = catalogue;
  const listed = policy.allowed.value;
  // What an administrator allowed by name is worth offering.
  const named = listed
    .filter((id) => !find(catalogue, id))
    .map((id): HarnessModel => ({
      id,
      label: id,
      description: null,
      isDefault: false,
      efforts: effortsOf(catalogue, id),
      acceptsImages: acceptsImages(catalogue, id),
    }));
  const standard = modelForTurn(catalogue, policy, { model: null, reasoningEffort: null });
  const usual = standard.ok ? standard.value.used : { model: null, reasoningEffort: null };
  const { lockedBy } = policy.effort;
  return {
    harness: policy.harness,
    testedWith: catalogue.testedWith,
    models: [...models, ...(policy.custom.value ? named : [])].map((model) => {
      const problem = modelProblem(catalogue, policy, model.id);
      return { ...model, efforts: [...model.efforts], allowed: !problem, reason: reasonOf(problem) };
    }),
    customAllowed:
      models.length > 0 && policy.custom.value && listed.length === 0 && policy.model.lockedBy === undefined,
    customEfforts: Efforts.options.filter((effort) => models.some(({ efforts }) => efforts.includes(effort))),
    default: usual,
    defaultEfforts: effortsOf(catalogue, usual.model),
    effortLocked: lockedBy ? `Locked for the whole ${lockedBy}` : null,
  };
}

function reasonOf(problem: ModelProblem | null): string | null {
  if (!problem) return null;
  if (problem.code === 'setting_locked') return `The model is locked for the whole ${String(problem.scope)}`;
  return `Not allowed by the settings of the ${String(problem.scope)}`;
}
