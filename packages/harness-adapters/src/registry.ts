import type { HarnessKind } from '@yoke/contracts';
import type { HarnessAdapter } from './adapter.ts';
import { createAntigravityHarness } from './antigravity/adapter.ts';
import { createClaudeCodeHarness } from './claude-code/adapter.ts';
import { createCodexHarness } from './codex/adapter.ts';
import { createFakeHarness } from './fake/adapter.ts';

export class UnknownHarnessError extends Error {
  override readonly name = 'UnknownHarnessError';
  readonly code = 'harness_not_enabled';
  readonly kind: string;
  constructor(kind: string) {
    super(`no harness adapter is registered for "${kind}"`);
    this.kind = kind;
  }
}

const FACTORIES = new Map<HarnessKind, () => HarnessAdapter>([
  ['fake', createFakeHarness],
  ['claude-code', () => createClaudeCodeHarness()],
  ['codex', () => createCodexHarness()],
  ['antigravity', () => createAntigravityHarness()],
]);

/** Throws `UnknownHarnessError` for a kind without an adapter. */
export function getHarnessAdapter(kind: string): HarnessAdapter {
  const create = FACTORIES.get(kind as HarnessKind);
  if (!create) throw new UnknownHarnessError(kind);
  return create();
}

export const registeredHarnessKinds = (): HarnessKind[] => [...FACTORIES.keys()];
