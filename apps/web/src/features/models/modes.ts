import type { HarnessModelsView, PermissionMode, PermissionModeView, Session } from '@yoke/contracts';

export const MODE_NAMES: Record<PermissionMode, string> = { auto: 'Auto', ask: 'Ask', plan: 'Plan' };

export function describeMode(
  mode: PermissionMode,
  { liveApproval }: Pick<HarnessModelsView, 'liveApproval'>,
): string {
  if (mode === 'auto') return 'Runs commands and changes files without asking; connectors keep their rules';
  if (mode === 'plan') return 'Only reads, and proposes what to do';
  return liveApproval
    ? 'Asks you before every command and change'
    : 'This harness cannot ask, so it refuses commands and changes';
}

export type Modes = Pick<HarnessModelsView, 'modes' | 'defaultMode' | 'liveApproval'>;

/** The modes as a session can use them: it keeps the rule for built-in tools it was created with. */
export function modesOf(view: Modes, { effective }: Pick<Session, 'effective'>): Modes {
  const kept = effective.settings?.['tools.builtinEffect']?.value ?? 'allow';
  if (kept === 'allow') return view;
  const modes = view.modes.map((item): PermissionModeView =>
    item.mode === 'auto' && item.allowed
      ? { ...item, allowed: false, reason: 'Built-in tools have to ask in this session' }
      : item,
  );
  return { ...view, modes, defaultMode: view.defaultMode === 'auto' ? 'ask' : view.defaultMode };
}
