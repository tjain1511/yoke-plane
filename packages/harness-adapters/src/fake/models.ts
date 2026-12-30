import type { ModelCatalogue } from '@yoke/contracts';

/** Made up. They differ in the efforts they have, and in whether they take images. */
export const FAKE_MODELS: ModelCatalogue = {
  testedWith: null,
  models: [
    {
      id: 'fake-standard',
      label: 'Fake Standard',
      description: 'For everyday tests',
      isDefault: true,
      efforts: ['low', 'medium', 'high'],
      acceptsImages: true,
    },
    {
      id: 'fake-deep',
      label: 'Fake Deep',
      description: 'Pretends to think for longer',
      isDefault: false,
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      acceptsImages: true,
    },
    {
      id: 'fake-fast',
      label: 'Fake Fast',
      description: 'Has no reasoning effort to choose and takes no images',
      isDefault: false,
      efforts: [],
      acceptsImages: false,
    },
  ],
};
