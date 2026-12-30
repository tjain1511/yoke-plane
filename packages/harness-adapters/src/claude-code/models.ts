import type { HarnessModel, ModelCatalogue } from '@yoke/contracts';

const EFFORTS: HarnessModel['efforts'] = ['low', 'medium', 'high', 'xhigh', 'max'];
/** An alias: a later version of the CLI may answer it with a newer model, which then has another name. */
const alias = (id: string, label: string, reportedAs: string, description: string): HarnessModel => ({
  ...{ id, label, description, isDefault: false, efforts: EFFORTS, acceptsImages: true, reportedAs },
});

/**
 * The aliases that this version offers in its own model picker. None is marked as the default, because
 * the CLI takes another one for an API key than for a subscription. The CLI hands images to each of them.
 */
export const CLAUDE_CODE_MODELS: ModelCatalogue = {
  testedWith: '2.1.358',
  models: [
    alias('opus', 'Opus 5.6', 'claude-opus-5-6', 'For complex work and everyday tasks'),
    alias('fable', 'Fable 5.2', 'claude-fable-5-2', 'For your toughest challenges'),
    alias('sonnet', 'Sonnet 5.6', 'claude-sonnet-5-6', 'Most efficient for simpler tasks'),
    alias('haiku', 'Haiku 5.5', 'claude-haiku-5-5', 'Fastest for quick answers'),
  ],
};
