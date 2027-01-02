import { MAX_SESSION_REPOSITORIES, type SessionRepositoryInput } from '@yoke/contracts';
import { Skeleton } from '@yoke/ui';
import { Folder, Plus, Server } from 'lucide-react';
import { useRef } from 'react';
import { focusComposer } from '../chat/focus.ts';
import { RepositoryPicker } from '../git/repository-picker.tsx';
import { ChoiceButton } from '../models/choice-button.tsx';
import { PROVIDER_ICONS } from '../providers/provider-icons.ts';
import { providerAbout } from '../providers/provider-about.tsx';
import { factsBesideOutline, providerName, providerTitle } from '../providers/providers.ts';
import type { OfferedProvider } from './choices.ts';
import { ChoicePicker } from './choice-picker.tsx';
import { ConnectorsChoice } from './connectors-choice.tsx';
import type { ChoiceName } from './refusals.ts';
import { PluginsChoice } from './plugins-choice.tsx';
import { useChosenPlugins } from './use-chosen-plugins.ts';
import { SecretsChoice } from './secrets-choice.tsx';
import { SkillsChoice } from './skills-choice.tsx';
import type { Choices } from './use-choices.ts';

export interface ChoiceRowProps {
  choices: Choices;
  /** Belongs to one chat and is not remembered, like the connectors and the secrets. */
  repositories: SessionRepositoryInput[];
  onRepositoriesChange: (repositories: SessionRepositoryInput[]) => void;
  connectorIds: string[];
  onConnectorsChange: (connectorIds: string[]) => void;
  /** Null: those that are on by default. */
  skillIds: string[] | null;
  onSkillsChange: (skillIds: string[]) => void;
  /** The same for plugins. */
  pluginIds: string[] | null;
  onPluginsChange: (pluginIds: string[]) => void;
  secretBindingIds: string[];
  onSecretsChange: (secretBindingIds: string[]) => void;
  /** Those given by default that the session goes without. */
  leftOutSecretBindingIds: string[];
  onLeaveSecretsOut: (secretBindingIds: string[]) => void;
  /** The choice that was refused. */
  refused: ChoiceName | null;
  /** Absent for people who cannot create a project. */
  onCreateProject?: (() => void) | undefined;
}

/** With room, a long name gives way. Without, the chips keep a width that says something and scroll. */
const chipClassName = 'max-w-44 @max-lg:shrink-0';
/** A count says nothing once it is cut. The names beside it give way. */
const countClassName = 'shrink-0';

/** Where a session runs and what it can reach, each already chosen, in one line. */
export function ChoiceRow({
  choices,
  repositories,
  onRepositoriesChange,
  connectorIds,
  onConnectorsChange,
  skillIds,
  onSkillsChange,
  pluginIds,
  onPluginsChange,
  secretBindingIds,
  onSecretsChange,
  leftOutSecretBindingIds,
  onLeaveSecretsOut,
  refused,
  onCreateProject,
}: ChoiceRowProps) {
  const { projects, project, offered, provider } = choices;
  const pickedRepository = useRef(false);
  const plugins = useChosenPlugins(project?.id, pluginIds);
  const usable = offered.filter(({ problem }) => problem === null);
  return (
    <div
      role="group"
      aria-label="Where the session runs and what it can reach"
      className="@container mt-2 flex items-center gap-1 border-x border-transparent px-2"
    >
      <div
        className={[
          'flex min-w-0 flex-1 items-center gap-1',
          // As wide as the message box, all of them fit only without their arrows and a little closer.
          '@lg:@max-3xl:gap-0.5 @lg:@max-3xl:[&_.lucide-chevron-down]:hidden',
          '@lg:@max-3xl:[&_button]:gap-1 @lg:@max-3xl:[&_button]:px-1.5',
          // Room for the focus ring, which the scrolling cuts off, and a fade where chips go on.
          '@max-lg:-my-1 @max-lg:-ml-1 @max-lg:overflow-x-auto @max-lg:py-1 @max-lg:pr-6 @max-lg:pl-1',
          '@max-lg:[mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] @max-lg:[scrollbar-width:none]',
        ].join(' ')}
      >
        {/* The last one adds another. Once it has chosen, it goes on as the picker of its branch. */}
        {[...repositories, null].slice(0, MAX_SESSION_REPOSITORIES).map((repository, index) => (
          <RepositoryPicker
            key={index}
            value={repository}
            adds
            taken={repositories.filter((other) => other !== repository)}
            invalid={refused === 'repository'}
            className="max-w-72 @max-lg:shrink-0"
            onChange={(chosen) => {
              pickedRepository.current = true;
              onRepositoriesChange(repositories.toSpliced(index, 1, ...(chosen ? [chosen] : [])));
            }}
            onCloseAutoFocus={(event) => {
              // As after the other choices, the person goes on writing.
              if (!pickedRepository.current) return;
              pickedRepository.current = false;
              event.preventDefault();
              focusComposer();
            }}
          />
        ))}
        {offered.length > 0 && (
          <ChoicePicker
            label="Compute provider"
            icon={provider ? PROVIDER_ICONS[provider.kind] : Server}
            value={provider ? providerName(provider) : 'No provider fits'}
            {...(provider && { fullValue: providerTitle(provider) })}
            hint={
              provider ? `Runs on ${providerTitle(provider)}` : 'No compute provider can run this harness'
            }
            // Still opens where there is nothing to choose, to say what the machine is like.
            chevron={usable.length !== 1}
            invalid={refused === 'provider' || provider === null}
            className={chipClassName}
            selected={provider?.id ?? null}
            options={offered.map(({ profile, problem }) => ({
              value: profile.id,
              label: providerTitle(profile),
              description: providerAbout(profile, describe(profile)),
              problem,
            }))}
            onSelect={(providerProfileId) => {
              choices.pick({ providerProfileId });
            }}
          />
        )}
        <ConnectorsChoice
          harness={choices.harness?.kind}
          selected={connectorIds}
          onChange={onConnectorsChange}
          plugins={plugins}
          onRemovePlugins={(pluginIds) => {
            onPluginsChange(plugins.map(({ id }) => id).filter((id) => !pluginIds.includes(id)));
          }}
          invalid={refused === 'connectors'}
          className={countClassName}
        />
        <SkillsChoice
          projectId={project?.id}
          selected={skillIds}
          onChange={onSkillsChange}
          invalid={refused === 'skills'}
          className={countClassName}
        />
        <PluginsChoice
          projectId={project?.id}
          selected={pluginIds}
          onChange={onPluginsChange}
          invalid={refused === 'plugins'}
          className={countClassName}
        />
        <SecretsChoice
          projectId={project?.id}
          selected={secretBindingIds}
          onChange={onSecretsChange}
          leftOut={leftOutSecretBindingIds}
          onLeaveOut={onLeaveSecretsOut}
          invalid={refused === 'secrets'}
          className={countClassName}
        />
        {/* With only one there is nothing to choose, and the session still belongs to it. */}
        {project && projects.length > 1 && (
          <ChoicePicker
            label="Project"
            icon={Folder}
            value={project.name}
            hint={`Belongs to the project ${project.name}`}
            invalid={refused === 'project'}
            className={chipClassName}
            selected={project.id}
            options={projects.map(({ id, name }) => ({ value: id, label: name }))}
            onSelect={(projectId) => {
              choices.pick({ projectId });
            }}
            {...(onCreateProject && {
              action: { label: 'Create a project', icon: Plus, onSelect: onCreateProject },
            })}
          />
        )}
        {!project && onCreateProject && (
          <ChoiceButton
            label="Project"
            value="Create a project"
            icon={Plus}
            chevron={false}
            className={chipClassName}
            onClick={onCreateProject}
          />
        )}
      </div>
    </div>
  );
}

/** What differs between providers and matters while a session runs. */
const describe = (profile: OfferedProvider['profile']): string =>
  factsBesideOutline(profile)
    .filter(({ name }) => name !== 'Harnesses')
    .map(({ name, value }) => `${name}: ${value}`)
    .join('. ');

/** As tall as the row, so that nothing moves when it is there. */
export function ChoiceRowSkeleton() {
  return (
    <div role="status" className="mt-2 flex h-8 items-center gap-3 px-4">
      <span className="sr-only">Loading what a session can use</span>
      <Skeleton className="w-24" />
      <Skeleton className="w-28" />
      <Skeleton className="w-20" />
    </div>
  );
}
