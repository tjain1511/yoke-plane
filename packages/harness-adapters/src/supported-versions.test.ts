import { SUPPORTED_HARNESS_VERSIONS } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { ANTIGRAVITY_MODELS } from './antigravity/models.ts';
import { CLAUDE_CODE_MODELS } from './claude-code/models.ts';
import { CODEX_MODELS } from './codex/models.ts';

it('has read the models from the supported version of each harness', () => {
  expect({
    'claude-code': CLAUDE_CODE_MODELS.testedWith,
    codex: CODEX_MODELS.testedWith,
    antigravity: ANTIGRAVITY_MODELS.testedWith,
  }).toEqual(SUPPORTED_HARNESS_VERSIONS);
});
