import type { HarnessModel, ModelCatalogue } from '@yoke/contracts';

const UP_TO_XHIGH = ['low', 'medium', 'high', 'xhigh'] as const satisfies HarnessModel['efforts'];
const UP_TO_MAX = [...UP_TO_XHIGH, 'max'] as const satisfies HarnessModel['efforts'];
const UP_TO_ULTRA = [...UP_TO_MAX, 'ultra'] as const satisfies HarnessModel['efforts'];

/**
 * What `model/list` of this version answers without a network, except its hidden models. Which of them
 * an account may use is only known when it does. It lists `image` among the inputs of all of them.
 */
export const CODEX_MODELS: ModelCatalogue = {
  testedWith: '0.179.0',
  models: [
    {
      id: 'gpt-6.3-astra',
      label: 'GPT-6.3-Astra',
      description: 'Our most capable and intuitive model.',
      isDefault: true,
      efforts: [...UP_TO_ULTRA, 'persistent'],
      acceptsImages: true,
    },
    {
      id: 'gpt-6.2-sol',
      label: 'GPT-6.2-Sol',
      description: 'Fast, go-to model for coding and everyday work.',
      isDefault: false,
      efforts: [...UP_TO_ULTRA],
      acceptsImages: true,
    },
    {
      id: 'gpt-6.2-astra',
      label: 'GPT-6.2-Astra',
      description: 'Previous generation model for complex coding and professional work.',
      isDefault: false,
      efforts: [...UP_TO_ULTRA],
      acceptsImages: true,
    },
    {
      id: 'gpt-6.1-terra',
      label: 'GPT-6.1 Terra',
      description: 'Efficient model that excels at visual understanding and computer use.',
      isDefault: false,
      efforts: [...UP_TO_ULTRA],
      acceptsImages: true,
    },
    {
      id: 'gpt-6.1-sol',
      label: 'GPT-6.1-Sol',
      description: 'Previous generation model for coding and everyday work.',
      isDefault: false,
      efforts: [...UP_TO_ULTRA],
      acceptsImages: true,
    },
    {
      id: 'gpt-6-astra',
      label: 'GPT-6-Astra',
      description: 'Previous generation model for complex coding and professional work.',
      isDefault: false,
      efforts: [...UP_TO_ULTRA],
      acceptsImages: true,
    },
    {
      id: 'gpt-6-sol',
      label: 'GPT-6-Sol',
      description: 'Legacy model for coding and everyday work.',
      isDefault: false,
      efforts: [...UP_TO_ULTRA],
      acceptsImages: true,
    },
    {
      id: 'gpt-6-luna',
      label: 'GPT-6-Luna',
      description: 'Fast and affordable model for easier tasks.',
      isDefault: false,
      efforts: [...UP_TO_MAX],
      acceptsImages: true,
    },
    {
      id: 'gpt-5.6-sol',
      label: 'GPT-5.6-Sol',
      description: 'Legacy model for coding and everyday work.',
      isDefault: false,
      efforts: [...UP_TO_ULTRA],
      acceptsImages: true,
    },
    {
      id: 'gpt-5.6-terra',
      label: 'GPT-5.6-Terra',
      description: 'Legacy balanced model for agentic coding.',
      isDefault: false,
      efforts: [...UP_TO_ULTRA],
      acceptsImages: true,
    },
    {
      id: 'gpt-5.6-luna',
      label: 'GPT-5.6-Luna',
      description: 'Legacy fast model for simpler tasks.',
      isDefault: false,
      efforts: [...UP_TO_MAX],
      acceptsImages: true,
    },
    {
      id: 'gpt-5.5',
      label: 'GPT-5.5',
      description: 'Legacy coding model.',
      isDefault: false,
      efforts: [...UP_TO_XHIGH],
      acceptsImages: true,
    },
  ],
};
