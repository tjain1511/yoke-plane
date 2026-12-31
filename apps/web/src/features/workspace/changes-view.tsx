import type { Session } from '@yoke/contracts';
import { useWorkspace } from '../../api/workspace-queries.ts';
import { PanelSection } from '../panel/panel-section.tsx';
import { repositoriesOf } from '../git/repositories.ts';
import { RepositoryWork } from '../git/repository-work.tsx';
import { ComparedFiles } from './compared-files.tsx';
import {
  Choice,
  chosenOf,
  LayoutToggle,
  RepositoryChoice,
  useRepositories,
  WrapToggle,
} from './controls.tsx';
import { Failed, LoadingRows, Quiet, Toolbar, Unavailable } from './parts.tsx';
import { useWorkspaceContext } from './workspace-context.ts';
import { RANGES } from './workspace-search.ts';
import { RANGE_NAMES, UNAVAILABLE } from './workspace-texts.ts';

const NOTHING = {
  base_to_files: 'Nothing changed since the base.',
  head_to_files: 'Everything is committed.',
  base_to_head: 'There is no commit that the base does not have.',
};

const readyOf = (session: Session) => repositoriesOf(session).filter(({ status }) => status === 'ready');

/** What differs between the files, the last commit and the base branch. */
export function ChangesView() {
  const { org, session, access, isBusy, repositorySeq, outputs, place, go } = useWorkspaceContext();
  const { query, repositories } = useRepositories();
  const { path, range = 'base_to_files' } = place;
  const { available } = outputs.files;
  const chosen = repositories && chosenOf(repositories, place.repository);
  const compared = useWorkspace(
    org,
    session.id,
    available && chosen ? { kind: 'compare', repository: chosen.path, range: { kind: range } } : null,
  );
  if (!available) return <Remembered />;
  if (!repositories) {
    return query.isError ? (
      <Failed title="The repositories could not be read" query={query} />
    ) : (
      <LoadingRows label="Looking for repositories" />
    );
  }
  if (!chosen) return <Quiet>There is no repository in the workspace.</Quiet>;
  // Somebody can have cloned another by hand, which the platform knows nothing about.
  const worked = readyOf(session).find(({ directory }) => (directory ?? '') === chosen.path);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar label="Changes">
        <RepositoryChoice
          repositories={repositories}
          chosen={chosen}
          onChange={(repository) => {
            go({ view: 'changes', repository, range });
          }}
        />
        <Choice
          label="What to compare"
          value={range}
          options={RANGES.map((value) => ({ value, name: RANGE_NAMES[value] }))}
          onChange={(next) => {
            go({ view: 'changes', repository: chosen.path, range: next });
          }}
        />
        {/* On a phone there is no room for more than its first letters. */}
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground max-sm:invisible">
          {chosen.branch ?? 'no branch'}
          {chosen.base !== null &&
            range !== 'head_to_files' &&
            ` compared with ${chosen.base === chosen.branch ? 'the pushed ' : ''}${chosen.base}`}
        </span>
        <LayoutToggle />
        <WrapToggle />
      </Toolbar>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {worked && (
          <div className="grid grid-cols-1 gap-3 border-b border-border p-4 text-sm">
            <RepositoryWork
              key={worked.id ?? worked.fullName}
              {...{ org, session, access, isBusy, repositorySeq }}
              repository={worked}
            />
          </div>
        )}
        {!compared.data ? (
          compared.isError ? (
            <Failed title="The changes could not be read" query={compared} />
          ) : (
            <LoadingRows label="Comparing" />
          )
        ) : compared.data.total === 0 ? (
          <Quiet>{NOTHING[range]}</Quiet>
        ) : (
          <ComparedFiles
            key={`${chosen.path} ${range} ${path ?? ''}`}
            repository={chosen.path}
            range={{ kind: range }}
            files={compared.data.files}
            total={compared.data.total}
            path={path}
          />
        )}
      </div>
    </div>
  );
}

/** The same as the platform has it from the last turn, while the machine cannot be asked. */
function Remembered() {
  const { org, session, access, isBusy, repositorySeq, outputs } = useWorkspaceContext();
  const repositories = readyOf(session);
  if (repositories.length === 0) return <Unavailable />;
  const { title, text } = UNAVAILABLE[outputs.files.reason ?? 'no_machine'];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <p role="status" className="border-b border-border p-4 text-xs text-muted-foreground">
        {title}. {text}
      </p>
      {repositories.map((repository) => (
        <PanelSection key={repository.id ?? repository.fullName} title={repository.fullName}>
          <RepositoryWork {...{ org, session, access, isBusy, repositorySeq, repository }} withFiles />
        </PanelSection>
      ))}
    </div>
  );
}
