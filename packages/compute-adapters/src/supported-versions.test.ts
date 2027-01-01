import { readFile } from 'node:fs/promises';
import { SUPPORTED_HARNESS_VERSIONS } from '@yoke/contracts';
import { expect, it } from 'vitest';
import { ANTIGRAVITY_RELEASES } from './machine-settings.ts';

it('supports the versions that the images and the Antigravity releases have', async () => {
  for (const file of [
    'deploy/containers/Containerfile.harness-live',
    'deploy/containers/Containerfile.harness-local',
  ]) {
    const image = await readFile(file, 'utf8');
    expect(image).toContain(`@anthropic-ai/claude-code@${SUPPORTED_HARNESS_VERSIONS['claude-code']}`);
    expect(image).toContain(`@openai/codex@${SUPPORTED_HARNESS_VERSIONS.codex}`);
  }
  const signIn = await readFile('deploy/containers/Containerfile.prod', 'utf8');
  expect(signIn).toContain(`@anthropic-ai/claude-code@${SUPPORTED_HARNESS_VERSIONS['claude-code']} `);
  expect(signIn).toContain(`@openai/codex@${SUPPORTED_HARNESS_VERSIONS.codex} `);
  expect(Object.keys(ANTIGRAVITY_RELEASES)).toContain(SUPPORTED_HARNESS_VERSIONS.antigravity);
});
