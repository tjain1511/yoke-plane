import type { HarnessKind } from '@yoke/contracts';
import { useState } from 'react';
import { useAccountPools } from '../../api/automation-queries.ts';
import { useGitHosts } from '../../api/git-queries.ts';
import {
  useHarnesses,
  useHarnessModels,
  useProjects,
  useProviderProfiles,
  useSessionDefaults,
} from '../../api/queries.ts';
import { lacksAccount } from '../harnesses/harnesses.ts';
import { useOrg } from '../shell/org-context.ts';
import {
  accountOptions,
  chooseAccount,
  chooseHarness,
  chooseMode,
  chooseModel,
  chooseProject,
  chooseProvider,
  offeredProviders,
} from './choices.ts';
import {
  type HarnessPreferences,
  type Preferences,
  readPreferences,
  savePreferences,
  withHarness,
} from './preferences.ts';

/** What stands between the person and a new session, which they or an administrator can solve. */
export type Missing = 'project' | 'account' | 'harness' | 'provider';

/** What the next session starts with. Every pick is remembered for the one after it. */
export function useChoices() {
  const { slug, me, organization, access } = useOrg();
  const [wish, setWish] = useState(() => readPreferences(me.user.id, organization.id));
  const wishFor = (change: (current: Preferences) => Preferences) => {
    const next = change(wish);
    setWish(next);
    savePreferences(me.user.id, organization.id, next);
  };

  const projects = useProjects(slug);
  const harnesses = useHarnesses(slug);
  const profiles = useProviderProfiles(slug);
  const project = chooseProject(projects.data?.items ?? [], wish);
  const hasProjects = !projects.isPending;
  const models = useHarnessModels(slug, project?.id, { enabled: hasProjects });
  const defaults = useSessionDefaults(slug, project?.id, { enabled: hasProjects });
  // Without these, a session starts with an account of the person or the organization.
  const pools = useAccountPools(slug, { enabled: access.useHarnessAccounts });

  // Says whether a repository can be chosen at all.
  const gitHosts = useGitHosts(slug, { enabled: access.useGitAccounts });

  const harness = chooseHarness(harnesses.data?.items ?? [], wish);
  const catalogue = models.data?.items.find((view) => view.harness === harness?.kind);
  const accounts = harness ? accountOptions(harness, pools.data?.items ?? []) : [];
  const account = chooseAccount(accounts, harness ? wish.harnesses?.[harness.kind]?.account : undefined);
  const offered = offeredProviders(profiles.data?.items ?? [], project, harness, defaults.data);
  const provider = chooseProvider(offered, harness, wish, defaults.data);

  const essential = [projects, harnesses, profiles];
  const failed = essential.filter(({ data, isError }) => data === undefined && isError);
  // An account that was just connected is on its way.
  const connecting = harnesses.isFetching && harness !== null && lacksAccount(harness);
  const settled =
    [...essential, models, defaults, pools].every(
      ({ isPending, fetchStatus }) => !isPending || fetchStatus === 'idle',
    ) &&
    // Not `isPending`: after an error the picker asks again, which would take the choices away again.
    (gitHosts.isFetched || !access.useGitAccounts) &&
    !connecting;

  const missing = ((): Missing | null => {
    if (!project) return 'project';
    if (!harness) return 'harness';
    if (lacksAccount(harness)) return 'account';
    return provider ? null : 'provider';
  })();

  return {
    settled,
    failed,
    missing,
    projects: projects.data?.items ?? [],
    harnesses: harnesses.data?.items ?? [],
    project,
    harness,
    catalogue,
    accounts,
    account,
    /** The account that the session will use, also when it is the only one. Null for a pool. */
    accountId: harness?.accounts.find(({ id }) => id === (account ?? accounts[0])?.value)?.id ?? null,
    offered,
    provider,
    model: chooseModel(catalogue, wish),
    permissionMode: chooseMode(catalogue, wish),
    pick: (change: Omit<Preferences, 'harnesses'>) => {
      wishFor((current) => ({ ...current, ...change }));
    },
    pickForHarness: (kind: HarnessKind, change: HarnessPreferences) => {
      wishFor((current) => withHarness({ ...current, harness: kind }, kind, change));
    },
  };
}
export type Choices = ReturnType<typeof useChoices>;
