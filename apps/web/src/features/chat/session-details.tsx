import type { Session, SessionRepository, SessionState } from '@yoke/contracts';
import {
  Button,
  Countdown,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetContent,
  SheetTitle,
  StatusBadge,
} from '@yoke/ui';
import {
  Bot,
  Folder,
  FolderGit2,
  Gauge,
  GitBranch,
  GitCommitHorizontal,
  KeyRound,
  type LucideIcon,
  MessageSquare,
  Server,
} from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { useSessionRepository } from '../../api/git-queries.ts';
import { useHarnesses, useProjects } from '../../api/queries.ts';
import { accessOf, type SessionAccess } from '../../lib/access.ts';
import { ChangesSection } from '../git/changes-section.tsx';
import { checkedOut, repositoriesOf } from '../git/repositories.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { PortsSection } from '../ports/ports-section.tsx';
import { usePages } from '../ports/use-pages.ts';
import { providerTitle } from '../providers/providers.ts';
import { effectiveSettings } from '../sessions/effective-settings.ts';
import { useOrg } from '../shell/org-context.ts';
import { SessionAccountLimits } from '../usage/account-limits.tsx';
import { SessionUsageSection } from '../usage/session-usage.tsx';
import { ActivitySection } from './activity-list.tsx';
import { ConnectorsSection } from './connectors-section.tsx';
import { DetailsSection } from './details-section.tsx';
import type { DetailsState } from './details-state.ts';
import { NetworksSection } from './networks-section.tsx';
import { SecretsSection } from './secrets-section.tsx';
import { SkillsSection } from './skills-section.tsx';
import type { Timeline } from './timeline.ts';

export interface SessionDetailsProps {
  /** For `aria-controls` of the button that shows and hides them. */
  id: string;
  org: string;
  session: Session;
  /** What it does. Null: not known yet. */
  sessionState: SessionState | null;
  access: SessionAccess;
  /** Whether a turn is queued, running or waiting for an approval. The machine is not idle then. */
  isBusy: boolean;
  /** Changes with every event about the repository. */
  repositorySeq: number;
  timeline: Timeline;
  state: DetailsState;
  /** Gets the focus back when the sheet closes. */
  toggle: RefObject<HTMLButtonElement | null>;
}

/** What the session runs on and what the agent can use: a column on wide screens, a sheet on others. */
export function SessionDetails({
  id,
  org,
  session,
  sessionState,
  access,
  isBusy,
  repositorySeq,
  timeline,
  state,
  toggle,
}: SessionDetailsProps) {
  const { organization } = useOrg();
  const mayOpenPorts = accessOf(organization.role).openAccess;
  const { wide, open, setOpen } = state;
  // Here and not in the section, so that a port that ended while the details were hidden is still reported.
  const ports = usePages(org, session, { enabled: mayOpenPorts, watched: open });

  const sections = (
    <>
      <EnvironmentSection {...{ org, session, sessionState, isBusy, repositorySeq }} />
      <ActivitySection
        timeline={timeline}
        onJump={() => {
          // As a sheet it covers the conversation.
          if (!wide) setOpen(false);
        }}
      />
      <ChangesSection {...{ org, session, access, isBusy, repositorySeq }} />
      <ConnectorsSection org={org} session={session} access={access} />
      <NetworksSection
        org={org}
        session={session}
        access={access}
        machineStatus={session.machine?.status ?? null}
      />
      <SkillsSection org={org} session={session} access={access} />
      <SecretsSection org={org} session={session} access={access} />
      {mayOpenPorts && <PortsSection org={org} session={session} ports={ports} />}
      <SessionUsageSection org={org} session={session} isBusy={isBusy} />
    </>
  );
  if (wide) {
    return (
      open && (
        <aside
          id={id}
          aria-label="Session details"
          className="relative w-76 shrink-0 animate-enter-right overflow-y-auto overscroll-contain border-l border-border"
        >
          {sections}
        </aside>
      )
    );
  }
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        id={id}
        aria-describedby={undefined}
        className="w-80"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          toggle.current?.focus();
        }}
      >
        <SheetTitle className="shrink-0 border-b border-border px-4 py-3.5 pr-12 text-base">
          Session details
        </SheetTitle>
        <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">{sections}</div>
      </SheetContent>
    </Sheet>
  );
}

/** An icon and a text. The name of the fact is only spoken: the icon stands for it. */
function Fact({
  icon: Icon,
  name,
  children,
  end,
}: {
  icon: LucideIcon;
  name: string;
  children: ReactNode;
  end?: ReactNode;
}) {
  return (
    <li className="flex min-w-0 items-start gap-2">
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 wrap-anywhere">
        <span className="sr-only">{name}: </span>
        {children}
      </div>
      {end}
    </li>
  );
}

function RepositoryFacts({ repository }: { repository: SessionRepository }) {
  const at = checkedOut(repository);
  const isCommit = repository.branch === null && repository.commit !== null;
  return (
    <>
      <Fact icon={FolderGit2} name="Repository">
        <a
          href={repository.url}
          target="_blank"
          rel="noreferrer noopener"
          className="rounded-sm underline-offset-4 hover:underline"
        >
          {repository.fullName}
        </a>
      </Fact>
      {at !== null && (
        <Fact icon={isCommit ? GitCommitHorizontal : GitBranch} name={isCommit ? 'Commit' : 'Branch'}>
          <span>{at}</span>
        </Fact>
      )}
    </>
  );
}

/** What git on the machine may sign in to, as the settings have it now. */
function ReachFact({
  org,
  session,
  repositories,
  repositorySeq,
}: Pick<SessionDetailsProps, 'org' | 'session' | 'repositorySeq'> & { repositories: SessionRepository[] }) {
  // The changes read the same.
  const place = { sessionId: session.id, repositoryId: repositories[0]?.id };
  const { data } = useSessionRepository(org, place, repositorySeq);
  if (!data) return null;
  if (data.access === 'account') {
    return (
      <Fact icon={KeyRound} name="Access to repositories">
        Git reaches every repository of the git account
      </Fact>
    );
  }
  if (repositories.every(({ accountId }) => accountId === null)) return null;
  return (
    <Fact icon={KeyRound} name="Access to repositories">
      {repositories.length === 1 ? 'Git reaches this repository only' : 'Git reaches these repositories only'}
    </Fact>
  );
}

function EnvironmentSection({
  org,
  session,
  sessionState,
  isBusy,
  repositorySeq,
}: Pick<SessionDetailsProps, 'org' | 'session' | 'sessionState' | 'isBusy' | 'repositorySeq'>) {
  const { machine, harness, provider, projectId } = session;
  const repositories = repositoriesOf(session);
  const projects = useProjects(org);
  const project = projects.data?.items.find(({ id }) => id === projectId);
  // Only the accounts that the person can use. That of somebody else's session stays unnamed.
  const account = useHarnesses(org)
    .data?.items.flatMap(({ accounts }) => accounts)
    .find(({ id }) => id === session.harnessAccountId);
  const alive = machine !== null && !['destroying', 'destroyed', 'failed'].includes(machine.status);
  const countdownClassName = 'text-xs [&>svg]:size-3.5';
  return (
    <DetailsSection title="Environment">
      <ul className="grid grid-cols-1 gap-2.5">
        {sessionState && (
          <Fact icon={MessageSquare} name="State" end={<StatusBadge kind="session" status={sessionState} />}>
            Agent
          </Fact>
        )}
        {(provider ?? machine) && (
          <Fact
            icon={Server}
            name="Provider"
            end={machine && <StatusBadge kind="machine" status={machine.status} />}
          >
            {provider && <span>{providerTitle(provider)}</span>}
            {machine && (
              <div className="mt-1 grid justify-items-start gap-1 text-xs text-muted-foreground">
                <span>Machine {machine.generation}</span>
                {machine.status === 'running' && !machine.working && !isBusy && machine.idleDeadlineAt && (
                  <Countdown
                    label="Pauses in"
                    deadline={machine.idleDeadlineAt}
                    warnBelowMs={60_000}
                    expiredLabel="Pausing"
                    className={countdownClassName}
                  />
                )}
                {alive && machine.lifetimeDeadlineAt && (
                  <Countdown
                    label="Expires in"
                    deadline={machine.lifetimeDeadlineAt}
                    expiredLabel="Expired"
                    className={countdownClassName}
                  />
                )}
              </div>
            )}
          </Fact>
        )}
        <Fact icon={Bot} name="Harness">
          <span>{HARNESS_NAMES[harness]}</span>
          {account && (
            <div className="mt-1 text-xs text-muted-foreground">
              <span className="sr-only">Account: </span>
              {account.label}
            </div>
          )}
        </Fact>
        {repositories.map((repository) => (
          <RepositoryFacts key={repository.id ?? repository.fullName} repository={repository} />
        ))}
        {repositories.length > 0 && <ReachFact {...{ org, session, repositories, repositorySeq }} />}
        {project && (
          <Fact icon={Folder} name="Project">
            <span>{project.name}</span>
          </Fact>
        )}
      </ul>
      <LimitsButton session={session} />
    </DetailsSection>
  );
}

/** The settings that count for the machine. Too long to be there all the time. */
function LimitsButton({ session }: { session: Session }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="-my-1 -ml-2 justify-self-start px-2 text-muted-foreground [&_svg]:size-4"
        >
          <Gauge aria-hidden />
          Limits
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Limits of this session"
        className="grid max-h-(--radix-popover-content-available-height) gap-4 overflow-y-auto"
      >
        <SessionAccountLimits accountId={session.harnessAccountId} />
        <dl className="grid gap-3">
          {effectiveSettings(session.effective).map(({ name, value, source }) => (
            <div key={name} className="grid gap-0.5">
              <dt className="text-xs text-muted-foreground">{name}</dt>
              <dd>
                <span className="font-medium">{value}</span>
                {source && <span className="text-muted-foreground"> ({source})</span>}
              </dd>
            </div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}
