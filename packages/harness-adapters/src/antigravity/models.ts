import type { HarnessModel, ModelCatalogue, ReasoningEffort } from '@yoke/contracts';
import { z } from 'zod';

const UP_TO_HIGH = ['low', 'medium', 'high'] as const satisfies HarnessModel['efforts'];
const UP_TO_XHIGH = [...UP_TO_HIGH, 'xhigh'] as const satisfies HarnessModel['efforts'];
const UP_TO_MAX = [...UP_TO_HIGH, 'max'] as const satisfies HarnessModel['efforts'];

/** The CLI names a model with its effort in its own records, as in `gemini-helium-high`. */
const model = (
  id: string,
  label: string,
  description: string,
  efforts: readonly ReasoningEffort[],
): HarnessModel => ({
  ...{ id, label, description, isDefault: false, efforts: [...efforts], acceptsImages: true },
  reportedAs: id,
});

const EVERY_PLAN = 'With every Google plan';
const PAID_PLAN = 'Needs Google AI Pro or Ultra';
const ENTERPRISE = 'Only with an enterprise plan or an API key';

/**
 * What this version offers, taken together: `agy models` lists what the login may use, and asks Google for
 * it. Helium and Hydrogen were seen with a real login, which had no others, and all but Helium and Claude
 * with an API key. The Claude names come from the program itself, their plans and efforts from
 * https://antigravity.google/docs/models. None is the default, because that depends on the login too.
 */
export const ANTIGRAVITY_MODELS: ModelCatalogue = {
  testedWith: '1.6.6',
  models: [
    model('gemini-helium', 'Gemini Helium', `${EVERY_PLAN}, not with an API key`, UP_TO_XHIGH),
    model('gemini-4-hydrogen', 'Gemini Hydrogen', `${EVERY_PLAN}, or an API key`, UP_TO_XHIGH),
    model('gemini-4-neon', 'Gemini Neon', `${PAID_PLAN}, or an API key`, UP_TO_XHIGH),
    model('gemini-4-carbon', 'Gemini Carbon', `${PAID_PLAN}, or an API key`, UP_TO_HIGH),
    model('claude-opus-5-5', 'Claude Opus 5.5', PAID_PLAN, UP_TO_MAX),
    model('claude-sonnet-5-5', 'Claude Sonnet 5.5', PAID_PLAN, UP_TO_MAX),
    model('gemini-4-argon', 'Gemini Argon', ENTERPRISE, UP_TO_HIGH),
    model('gemini-3.8-flash', 'Gemini 3.8 Flash', ENTERPRISE, UP_TO_HIGH),
    model('gemini-3.7-flash', 'Gemini 3.7 Flash', ENTERPRISE, UP_TO_HIGH),
    model('gemini-3.6-flash', 'Gemini 3.6 Flash', ENTERPRISE, UP_TO_HIGH),
    model('gemini-3.1-pro', 'Gemini 3.1 Pro', ENTERPRISE, ['low', 'high']),
  ],
};

/** A name can carry the effort. */
const NAMED_EFFORT = /-(?:none|low|medium|high|xhigh|max)$/;

const Options = z.array(z.object({ value: z.string(), name: z.string() }));
const Opened = z.object({
  models: z.object({
    availableModels: z.array(z.object({ modelId: z.string(), name: z.string() })),
    currentModelId: z.string(),
  }),
  configOptions: z.array(z.object({ id: z.string(), options: Options.catch([]) })).default([]),
});
/** What the login of a session has, as the CLI says when it opens one. */
export type OfferedModels = z.infer<typeof Opened>;

export const offeredModels = (opened: unknown): OfferedModels | undefined => Opened.safeParse(opened).data;

/**
 * The name to ask for, which always has its effort, or null for the default of the login. The CLI starts
 * each turn with that one, also in a conversation that used another. Throws for what the login does not have.
 */
export function chosenModel(
  name: string | null,
  effort: ReasoningEffort | null,
  offered: OfferedModels | undefined,
): string | null {
  if (name === null && effort === null) return null;
  if (!offered) {
    if (name === null) throw new Error('Antigravity did not say which model the effort is for.');
    return effort === null ? name : `${name.replace(NAMED_EFFORT, '')}-${effort}`;
  }
  const { availableModels, currentModelId } = offered.models;
  const ids = availableModels.map(({ modelId }) => modelId);
  if (name !== null && effort === null && ids.includes(name)) return name;
  const family = (name ?? currentModelId).replace(NAMED_EFFORT, '');
  const efforts = ids.filter((id) => id.replace(NAMED_EFFORT, '') === family);
  if (efforts.length === 0) {
    const families = offered.configOptions.find(({ id }) => id === 'model')?.options;
    const labels = families?.map((option) => option.name) ?? ids;
    throw new Error(
      `The Antigravity account of this session has no model “${family}”.` +
        (labels.length > 0 ? ` It has: ${labels.join(', ')}.` : ''),
    );
  }
  // The CLI lists the effort that it takes by itself first.
  const wanted = effort === null ? efforts[0] : efforts.find((id) => id === `${family}-${effort}`);
  if (wanted === undefined) {
    const known = efforts.map((id) => id.slice(family.length + 1)).join(', ');
    throw new Error(
      `Antigravity has no effort “${effort ?? ''}” for the model “${family}”. It has: ${known}.`,
    );
  }
  return wanted;
}
