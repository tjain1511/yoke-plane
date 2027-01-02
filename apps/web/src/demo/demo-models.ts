import type { HarnessModel, HarnessModelsView, ReasoningEffort } from '@yoke/contracts';

const EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

const model = (id: string, label: string, description: string, change: Partial<HarnessModel> = {}) => ({
  ...{ id, label, description, isDefault: false, efforts: EFFORTS },
  ...{ allowed: true, reason: null, acceptsImages: true },
  ...change,
});

const GEMINI_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];
/** Antigravity names a model with its effort in its own records. */
const gemini = (id: string, label: string, description: string, efforts: ReasoningEffort[]) =>
  model(id, label, description, { efforts, reportedAs: id });

const view = (
  harness: HarnessModelsView['harness'],
  models: HarnessModelsView['models'],
  change: Partial<HarnessModelsView> = {},
): HarnessModelsView => ({
  harness,
  testedWith: null,
  models,
  customAllowed: true,
  customEfforts: EFFORTS,
  default: { model: null, reasoningEffort: null },
  defaultEfforts: models.find(({ isDefault }) => isDefault)?.efforts ?? EFFORTS,
  effortLocked: null,
  modes: (['auto', 'ask', 'plan'] as const).map((mode) => ({ mode, allowed: true, reason: null })),
  defaultMode: 'auto',
  liveApproval: true,
  background: { messages: true, keepsBackground: true },
  compaction: { manual: true, instructions: true },
  images: { accepted: true, allowed: true, maxBytes: 5 * 1024 * 1024, maxPerMessage: 6 },
  ...change,
});

/** Like the API lists them: few, some with one that is not allowed, and many. */
export const harnessModels = (): HarnessModelsView[] => [
  view('fake', [
    model('fake-standard', 'Fake Standard', 'For everyday tests', {
      isDefault: true,
      efforts: ['low', 'medium', 'high'],
    }),
    model('fake-deep', 'Fake Deep', 'Pretends to think for longer'),
    model('fake-fast', 'Fake Fast', 'Has no reasoning effort to choose', {
      efforts: [],
      acceptsImages: false,
    }),
  ]),
  view('claude-code', [
    model('opus', 'Opus', 'For complex work and everyday tasks', { reportedAs: 'claude-opus-5-6' }),
    {
      ...model('fable', 'Fable', 'For your toughest challenges', { reportedAs: 'claude-fable-5-2' }),
      allowed: false,
      reason: 'Not allowed by the settings of the organization',
    },
    model('sonnet', 'Sonnet', 'Most efficient for simpler tasks', { reportedAs: 'claude-sonnet-5-6' }),
    model('haiku', 'Haiku', 'Fastest for quick answers', { reportedAs: 'claude-haiku-5-5' }),
  ]),
  view(
    'codex',
    [
      model('gpt-6.3-astra', 'GPT-6.3-Astra', 'Our most capable and intuitive model.', {
        isDefault: true,
        efforts: [...EFFORTS, 'ultra', 'persistent'],
      }),
      model('gpt-6.2-sol', 'GPT-6.2-Sol', 'Fast, go-to model for coding and everyday work.'),
      model(
        'gpt-6.2-astra',
        'GPT-6.2-Astra',
        'Previous generation model for complex coding and professional work.',
      ),
      model(
        'gpt-6.1-terra',
        'GPT-6.1 Terra',
        'Efficient model that excels at visual understanding and computer use.',
      ),
      model('gpt-6.1-sol', 'GPT-6.1-Sol', 'Previous generation model for coding and everyday work.'),
      model(
        'gpt-6-astra',
        'GPT-6-Astra',
        'Previous generation model for complex coding and professional work.',
      ),
      model('gpt-6-sol', 'GPT-6-Sol', 'Legacy model for coding and everyday work.'),
      model('gpt-6-luna', 'GPT-6-Luna', 'Fast and affordable model for easier tasks.'),
      model('gpt-5.6-sol', 'GPT-5.6-Sol', 'Legacy model for coding and everyday work.'),
      model('gpt-5.6-terra', 'GPT-5.6-Terra', 'Legacy balanced model for agentic coding.'),
      model('gpt-5.6-luna', 'GPT-5.6-Luna', 'Legacy fast model for simpler tasks.'),
      model('gpt-5.5', 'GPT-5.5', 'Legacy coding model.', { efforts: ['low', 'medium', 'high', 'xhigh'] }),
    ],
    {
      default: { model: null, reasoningEffort: 'medium' },
      compaction: { manual: true, instructions: false },
    },
  ),
  view(
    'antigravity',
    [
      gemini('gemini-helium', 'Gemini Helium', 'With every Google plan, not with an API key', GEMINI_EFFORTS),
      gemini('gemini-4-hydrogen', 'Gemini Hydrogen', 'With every Google plan, or an API key', GEMINI_EFFORTS),
      gemini('gemini-4-neon', 'Gemini Neon', 'Needs Google AI Pro or Ultra, or an API key', GEMINI_EFFORTS),
      gemini('gemini-4-carbon', 'Gemini Carbon', 'Needs Google AI Pro or Ultra, or an API key', [
        'low',
        'medium',
        'high',
      ]),
      gemini('claude-opus-5-5', 'Claude Opus 5.5', 'Needs Google AI Pro or Ultra', [
        ...(['low', 'medium', 'high', 'max'] as const),
      ]),
      gemini('gemini-3.1-pro', 'Gemini 3.1 Pro', 'Only with an enterprise plan or an API key', [
        'low',
        'high',
      ]),
    ],
    {
      testedWith: '1.6.6',
      background: { messages: true, keepsBackground: false },
      defaultEfforts: ['low', 'high'],
    },
  ),
];
