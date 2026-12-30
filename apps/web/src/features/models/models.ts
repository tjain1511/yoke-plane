import {
  type HarnessModel,
  type HarnessModelsView,
  type ModelChange,
  type ModelChoice,
  ReasoningEffort,
} from '@yoke/contracts';

export const EFFORT_NAMES: Record<ReasoningEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
};

/**
 * What a harness adds to the name of a model in an answer: a date, a variant or the effort, as in
 * `claude-opus-5-6[1m]` and `gemini-helium-high`. Null when it means another model.
 */
function addedTo({ reportedAs, efforts }: HarnessModel, name: string) {
  if (reportedAs === undefined || !name.startsWith(reportedAs)) return null;
  const added = name.slice(reportedAs.length);
  const effort = efforts.find((one) => added === `-${one}`) ?? null;
  return effort !== null || /^(-\d{8})?(\[\w+\])?$/.test(added) ? { effort } : null;
}

/** What people call a model, by its ID or the name in an answer. One that is not listed is its own name. */
export const modelLabel = (view: HarnessModelsView | undefined, id: string): string =>
  (view?.models.find((model) => model.id === id) ?? view?.models.find((model) => addedTo(model, id)))
    ?.label ?? id;

/** The effort that a harness names with the model in an answer. */
export const reportedEffort = (view: HarnessModelsView | undefined, name: string): ReasoningEffort | null =>
  view?.models.map((model) => addedTo(model, name)?.effort).find(Boolean) ?? null;

/** The model that the harness takes when nobody names one, if that is known. */
const ownModel = (view: HarnessModelsView | undefined) =>
  view?.default.model ?? view?.models.find(({ isDefault }) => isDefault)?.id ?? null;

/** As the API decides it. A model that is not listed may well take them. */
export const modelTakesImages = (view: HarnessModelsView, model: string | null): boolean =>
  view.models.find(({ id }) => id === (model ?? ownModel(view)))?.acceptsImages ?? true;

/** What "no choice" means here, for example `Default (Opus)`. */
export function defaultLabel(view: HarnessModelsView | undefined): string {
  const model = ownModel(view);
  return model === null ? 'Default' : `Default (${modelLabel(view, model)})`;
}

/** The efforts that go with a model, least first. */
export function effortsFor(view: HarnessModelsView, model: string | null): ReasoningEffort[] {
  if (model === null) return view.defaultEfforts;
  return view.models.find(({ id }) => id === model)?.efforts ?? view.customEfforts;
}

export const withEffort = (name: string, effort: ReasoningEffort | null) =>
  effort === null ? name : `${name}, ${EFFORT_NAMES[effort].toLowerCase()}`;

/** A choice in a few words, for example `Opus, high`. */
export const choiceLabel = (
  view: HarnessModelsView | undefined,
  { model = null, reasoningEffort = null }: ModelChange,
): string => withEffort(model === null ? defaultLabel(view) : modelLabel(view, model), reasoningEffort);

/** The model that will answer, also when nobody chose it. */
export function answeringModel(view: HarnessModelsView, { model }: ModelChoice): string {
  const answering = model ?? ownModel(view);
  return answering === null ? 'Default' : modelLabel(view, answering);
}

/** The effort that a model gets when nobody chooses one, or null where only the harness knows. */
export function defaultEffort(view: HarnessModelsView, model: string | null): ReasoningEffort | null {
  const { reasoningEffort } = view.default;
  return reasoningEffort !== null && effortsFor(view, model).includes(reasoningEffort)
    ? reasoningEffort
    : null;
}

/** The effort that the answer gets, also when nobody chose it. Null where that is not known. */
export const answeringEffort = (view: HarnessModelsView, { model, reasoningEffort }: ModelChoice) =>
  reasoningEffort ?? defaultEffort(view, model);

/** How a control shows what will answer, and what a screen reader hears. */
export function describeAnswering(view: HarnessModelsView, choice: ModelChoice) {
  const effort = answeringEffort(view, choice);
  const value = answeringModel(view, choice);
  return {
    value,
    trail: effort && EFFORT_NAMES[effort],
    spoken: effort === null ? value : `${value}, effort ${EFFORT_NAMES[effort].toLowerCase()}`,
  };
}

export const isListed = (view: HarnessModelsView, model: string | null) =>
  model === null || view.models.some(({ id }) => id === model);

/** How many models are shown before the others, next to the default. */
const FIRST_MODELS = 4;

/**
 * The models to show at first, and those behind "More models", both in the order of the catalogue. What
 * can be chosen comes before what cannot, and the chosen one is always among the first.
 */
export function splitModels({ models }: HarnessModelsView, chosen: string | null) {
  const byUse = [...models.filter(({ allowed }) => allowed), ...models.filter(({ allowed }) => !allowed)];
  // One more takes no more room than the row that would hide it.
  const count = models.length === FIRST_MODELS + 1 ? models.length : FIRST_MODELS;
  const shown = new Set([...byUse.slice(0, count).map(({ id }) => id), chosen]);
  return {
    first: models.filter(({ id }) => shown.has(id)),
    more: models.filter(({ id }) => !shown.has(id)),
  };
}

/** The choice after taking another model. An effort that it does not have is given up, as in the API. */
export function withModel(view: HarnessModelsView, current: ModelChoice, model: string | null): ModelChoice {
  const { reasoningEffort } = current;
  const kept = reasoningEffort !== null && effortsFor(view, model).includes(reasoningEffort);
  return { model, reasoningEffort: kept ? reasoningEffort : null };
}
