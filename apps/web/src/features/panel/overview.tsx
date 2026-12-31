import type { Session } from '@yoke/contracts';
import {
  Button,
  CopyButton,
  Countdown,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@yoke/ui';
import { Blocks, Bot, Cable, FolderGit2, GraduationCap, type LucideIcon, Plug, Plus } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { useHarnesses, useProjects } from '../../api/queries.ts';
import { useSecretBindings } from '../../api/secrets-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { formatDateTime, shortId } from '../../lib/format.ts';
import { cloneOf, type Timeline } from '../chat/timeline.ts';
import { repositoriesOf } from '../git/repositories.ts';
import { AddRepository, RepositoryList, useGitReach } from '../git/repository-list.tsx';
import { useHasGitHost } from '../git/repository-picker.tsx';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { providerTitle } from '../providers/providers.ts';
import { effectiveSettings } from '../sessions/effective-settings.ts';
import { SessionUsageRow } from '../usage/session-usage.tsx';
import { ConnectorsRow } from './connectors-row.tsx';
import { NetworksRow } from './networks-row.tsx';
import { ExpandableRow, PanelRow } from './panel-row.tsx';
import { PanelSection } from './panel-section.tsx';
import { PluginsRow } from './plugins-row.tsx';
import { SecretsRow } from './secrets-row.tsx';
import { SkillsRow } from './skills-row.tsx';

type Row = 'connectors' | 'skills' | 'plugins' | 'connections' | 'networks' | 'usage' | 'details';

interface OverviewProps {
  org: string;
  session: Session;
  access: SessionAccess;
  timeline: Timeline;
  /** Whether a turn is queued, running or waiting for an approval. The machine is not idle then. */
  isBusy: boolean;
}

/** What the session works in and what its agent has. Its state is in the header, its model in the composer. */
export function Overview({ org, session, access, timeline, isBusy }: OverviewProps) {
  const [opened, setOpened] = useState<Partial<Record<Row, boolean>>>({});
  const root = useRef<HTMLDivElement>(null);
  const { repositorySeq } = timeline;
  const canChange = access === 'write' && session.status === 'open';
  const show = (row: Row, open: boolean) => {
    setOpened((before) => ({ ...before, [row]: open }));
  };
  const idOf = (row: Row) => `${session.id}-${row}`;
  const rowOf = (row: Row) => ({
    id: idOf(row),
    open: opened[row] ?? false,
    onOpenChange: (open: boolean) => {
      show(row, open);
    },
  });
  const shared = { org, session, access };
  return (
    <div ref={root} className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {repositoriesOf(session).length > 0 && (
        <PanelSection title="Repositories" count={repositoriesOf(session).length}>
          <RepositoryList
            {...{ ...shared, isBusy, repositorySeq }}
            progressOf={(id) => cloneOf(timeline, id)?.notice.progress ?? null}
          />
        </PanelSection>
      )}
      <PanelSection title="Agent">
        <div className="grid grid-cols-1">
          <Harness org={org} session={session} />
          <ConnectorsRow {...shared} {...rowOf('connectors')} />
          <SkillsRow {...shared} {...rowOf('skills')} />
          <PluginsRow {...shared} {...rowOf('plugins')} />
          <SecretsRow {...shared} {...rowOf('connections')} />
          <NetworksRow
            {...shared}
            {...rowOf('networks')}
            open={opened.networks}
            machineStatus={session.machine?.status ?? null}
          />
          <SessionUsageRow {...{ org, session, isBusy }} {...rowOf('usage')} />
        </div>
        {canChange && (
          <Add
            org={org}
            session={session}
            onAdd={(row) => {
              show(row, true);
              // Once it is there. The menu gives the focus back before.
              requestAnimationFrame(() => {
                const button = document.getElementById(idOf(row));
                button?.focus();
                button?.scrollIntoView({ block: 'nearest' });
              });
            }}
          />
        )}
      </PanelSection>
      <div className="border-t border-border px-4 py-2 text-sm">
        <ExpandableRow {...rowOf('details')} label="Details">
          <Details {...{ org, session, isBusy, repositorySeq }} />
        </ExpandableRow>
      </div>
    </div>
  );
}

function Harness({ org, session }: Pick<OverviewProps, 'org' | 'session'>) {
  // Only the accounts that the person can use. That of somebody else's session stays unnamed.
  const account = useHarnesses(org)
    .data?.items.flatMap(({ accounts }) => accounts)
    .find(({ id }) => id === session.harnessAccountId);
  return (
    <PanelRow icon={Bot} label={HARNESS_NAMES[session.harness]}>
      {account && (
        <>
          <span className="sr-only">Account: </span>
          <span title={account.label}>{account.label}</span>
        </>
      )}
    </PanelRow>
  );
}

type Addable = Extract<Row, 'connectors' | 'skills' | 'plugins' | 'connections'>;
const ADDABLE: readonly { row: Addable; name: string; icon: LucideIcon }[] = [
  { row: 'connectors', name: 'Connector', icon: Cable },
  { row: 'skills', name: 'Skill', icon: GraduationCap },
  { row: 'plugins', name: 'Plugin', icon: Blocks },
  { row: 'connections', name: 'Connection', icon: Plug },
];

/** The one way to give a session more. What it has already, it takes away where it is listed. */
function Add({
  org,
  session,
  onAdd,
}: Pick<OverviewProps, 'org' | 'session'> & { onAdd: (row: Addable) => void }) {
  const hasHost = useHasGitHost();
  const connections = useSecretBindings(org, { projectId: session.projectId }).data?.items;
  const canConnect = connections?.some(({ mode }) => mode === 'optional') ?? false;
  const trigger = useRef<HTMLButtonElement>(null);
  const added = useRef(false);
  return (
    <AddRepository
      org={org}
      session={session}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        trigger.current?.focus();
      }}
    >
      {(openRepositories) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={trigger}
              variant="ghost"
              size="sm"
              // Its picture is below those of the rows.
              className="-ml-2 justify-self-start px-2 text-sm text-muted-foreground [&_svg]:size-4"
            >
              <Plus aria-hidden />
              Add…
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            onCloseAutoFocus={(event) => {
              // It goes to what was opened.
              if (added.current) event.preventDefault();
              added.current = false;
            }}
          >
            {hasHost && (
              <DropdownMenuItem
                onSelect={() => {
                  added.current = true;
                  openRepositories();
                }}
              >
                <FolderGit2 aria-hidden />
                Repository
              </DropdownMenuItem>
            )}
            {ADDABLE.map(
              ({ row, name, icon: Icon }) =>
                (row !== 'connections' || canConnect) && (
                  <DropdownMenuItem
                    key={row}
                    onSelect={() => {
                      added.current = true;
                      onAdd(row);
                    }}
                  >
                    <Icon aria-hidden />
                    {name}
                  </DropdownMenuItem>
                ),
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </AddRepository>
  );
}

const countdownClassName = 'text-xs [&>svg]:size-3.5';

/** For whoever looks after the session or asks for help with it. Nobody needs it to work. */
function Details({
  org,
  session,
  isBusy,
  repositorySeq,
}: Pick<OverviewProps, 'org' | 'session' | 'isBusy'> & { repositorySeq: number }) {
  const { machine, provider, projectId } = session;
  const project = useProjects(org).data?.items.find(({ id }) => id === projectId);
  const reach = useGitReach(org, session, repositorySeq);
  const alive = machine !== null && !['destroying', 'destroyed', 'failed'].includes(machine.status);
  const pauses = machine?.status === 'running' && !machine.working && !isBusy && machine.idleDeadlineAt;
  const facts: [name: string, value: ReactNode][] = [];
  const add = (name: string, value: ReactNode) => facts.push([name, value]);
  if (project) add('Project', project.name);
  if (provider) add('Provider', providerTitle(provider));
  if (machine) add('Machine', `Number ${String(machine.generation)}`);
  for (const { name, value, source } of effectiveSettings(session.effective)) {
    add(name, source ? `${value} (${source})` : value);
  }
  if (reach !== null) add('Git reaches', reach);
  add('Created', formatDateTime(session.createdAt));
  add('Last active', formatDateTime(session.lastActivityAt));
  add(
    'Session ID',
    <span className="inline-flex items-center gap-1 font-mono">
      …{shortId(session.id)}
      <CopyButton value={session.id} label="Copy the session ID" says className="-my-1.5 -mr-1.5" />
    </span>,
  );
  return (
    <>
      {alive && (Boolean(pauses) || machine.lifetimeDeadlineAt !== null) && (
        <div className="grid justify-items-start gap-1">
          {pauses && (
            <Countdown
              label="Pauses in"
              deadline={pauses}
              warnBelowMs={60_000}
              expiredLabel="Pausing"
              className={countdownClassName}
            />
          )}
          {machine.lifetimeDeadlineAt && (
            <Countdown
              label="Expires in"
              deadline={machine.lifetimeDeadlineAt}
              className={countdownClassName}
            />
          )}
        </div>
      )}
      <dl className="grid grid-cols-1 gap-2">
        {facts.map(([name, value]) => (
          <div key={name} className="flex items-baseline justify-between gap-4">
            <dt className="shrink-0 text-muted-foreground">{name}</dt>
            <dd className="min-w-0 text-right wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
