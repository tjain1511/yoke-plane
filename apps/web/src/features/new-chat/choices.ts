import type {
  AccountPoolView,
  HarnessModelsView,
  HarnessView,
  ModelChoice,
  PermissionMode,
  Project,
  ProviderProfileView,
  SessionDefaults,
} from '@yoke/contracts';
import { accountCount, poolChoice } from '../automation/account-pools.ts';
import { harnessProblem, lacksAccount } from '../harnesses/harnesses.ts';
import { effortsFor } from '../models/models.ts';
import { providerProblem } from '../providers/providers.ts';
import type { Preferences } from './preferences.ts';

/**
 * What a new chat starts with, worked out from what there is and what the person chose last. A choice that
 * is no longer possible gives way to the default of the settings, and that to the first one that works.
 */

export const chooseProject = (projects: readonly Project[], { projectId }: Preferences): Project | null =>
  projects.find(({ id }) => id === projectId) ?? projects[0] ?? null;

/** One that cannot be used yet only when none can, so that the person is asked to connect it. */
export function chooseHarness(harnesses: readonly HarnessView[], wish: Preferences): HarnessView | null {
  const usable = harnesses.filter((harness) => harnessProblem(harness) === null);
  return (
    usable.find(({ kind }) => kind === wish.harness) ??
    usable.find(({ kind }) => kind !== 'fake') ??
    usable[0] ??
    harnesses.find((harness) => lacksAccount(harness) && harness.kind === wish.harness) ??
    harnesses.find(lacksAccount) ??
    null
  );
}

export interface AccountOption {
  value: string;
  label: string;
  description: string;
}

/** The accounts and pools of a harness, the person's own first, as the API would choose. */
export function accountOptions(
  { kind, accounts }: HarnessView,
  pools: readonly AccountPoolView[],
): AccountOption[] {
  const personal = accounts.filter(({ scope }) => scope === 'personal');
  const shared = accounts.filter(({ scope }) => scope !== 'personal');
  return [
    ...personal.map(({ id, label }) => ({ value: id, label, description: 'Yours' })),
    ...shared.map(({ id, label }) => ({ value: id, label, description: 'The organization’s' })),
    ...pools
      .filter(({ harness }) => harness === kind)
      .map(({ id, name, accounts: members }) => ({
        value: poolChoice(id),
        label: name,
        description: `Pool of ${accountCount(members.length)}`,
      })),
  ];
}

/** Null when there is nothing to choose: the API takes the only one. */
export function chooseAccount(options: readonly AccountOption[], wished: string | undefined) {
  if (options.length < 2) return null;
  return options.find(({ value }) => value === wished) ?? options[0] ?? null;
}

export interface OfferedProvider {
  profile: ProviderProfileView;
  /** Why it cannot be chosen, or null. */
  problem: string | null;
}

/** The enabled profiles of a project, with what stands in the way of each. */
export function offeredProviders(
  profiles: readonly ProviderProfileView[],
  project: Project | null,
  harness: HarnessView | null,
  defaults: SessionDefaults | undefined,
): OfferedProvider[] {
  const allowed = defaults?.provider.allowedProfileIds ?? [];
  return profiles
    .filter(({ disabled, projectId }) => !disabled && (projectId === null || projectId === project?.id))
    .map((profile) => ({
      profile,
      problem:
        allowed.length > 0 && !allowed.includes(profile.id)
          ? 'not allowed by your organization'
          : harness && providerProblem(profile, harness.kind),
    }));
}

export function chooseProvider(
  offered: readonly OfferedProvider[],
  harness: HarnessView | null,
  { providerProfileId }: Preferences,
  defaults: SessionDefaults | undefined,
): ProviderProfileView | null {
  const usable = offered.filter(({ problem }) => problem === null).map(({ profile }) => profile);
  const preset = harness && defaults?.provider.defaultProfileIds[harness.kind];
  return (
    usable.find(({ id }) => id === providerProfileId) ??
    usable.find(({ id }) => id === preset) ??
    usable[0] ??
    null
  );
}

/** Null for what follows the settings. */
export function chooseModel(view: HarnessModelsView | undefined, { harnesses }: Preferences): ModelChoice {
  const { model = null, reasoningEffort = null } = (view && harnesses?.[view.harness]) ?? {};
  if (!view) return { model: null, reasoningEffort: null };
  const listed = view.models.find(({ id }) => id === model);
  const possible = listed ? listed.allowed : view.customAllowed;
  const kept = possible ? model : null;
  const fits =
    reasoningEffort !== null &&
    view.effortLocked === null &&
    kept === model &&
    effortsFor(view, kept).includes(reasoningEffort);
  return { model: kept, reasoningEffort: fits ? reasoningEffort : null };
}

export const chooseMode = (
  view: HarnessModelsView | undefined,
  { permissionMode }: Preferences,
): PermissionMode | null =>
  view?.modes.find(({ mode, allowed }) => allowed && mode === permissionMode)?.mode ?? null;
