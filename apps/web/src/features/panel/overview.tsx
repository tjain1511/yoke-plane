import type { Session } from '@yoke/contracts';
import { Button, CopyButton, Countdown } from '@yoke/ui';
import { Bot, Package, Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useHarnesses, useProjects } from '../../api/queries.ts';
import { useOutputs } from '../../api/workspace-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { formatDateTime, shortId } from '../../lib/format.ts';
import { BackgroundSection } from '../background/background-section.tsx';
import { cloneOf, type Timeline } from '../chat/timeline.ts';
import { counted, repositoriesOf } from '../git/repositories.ts';
import { AddRepository, RepositoryList, useGitReach } from '../git/repository-list.tsx';
import { useHasGitHost } from '../git/repository-picker.tsx';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { providerTitle } from '../providers/providers.ts';
import { effectiveSettings } from '../sessions/effective-settings.ts';
import { SessionUsageRow } from '../usage/session-usage.tsx';
import { ConnectorsRow } from './connectors-row.tsx';
import { NetworksRow } from './networks-row.tsx';
import { ExpandableRow, LinkRow, namesOf, PanelRow } from './panel-row.tsx';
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
  /** Goes to the tab with what came out of the session. */
  onShowOutputs: () => void;
}

/** What the session works in and what its agent has. Its state is in the header, its model in the composer. */
export function Overview({ org, session, access, timeline, isBusy, onShowOutputs }: OverviewProps) {
  const [opened, setOpened] = useState<Partial<Record<Row, boolean>>>({});
  const hasHost = useHasGitHost();
  const count = repositoriesOf(session).length;
  const { repositorySeq } = timeline;
  const canAdd = hasHost && access === 'write' && session.status === 'open';
  const rowOf = (row: Row) => ({
    open: opened[row] ?? false,
    onOpenChange: (open: boolean) => {
      setOpened((before) => ({ ...before, [row]: open }));
    },
  });
  const shared = { org, session, access };
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <BackgroundSection {...{ org, session, timeline }} canStop={access === 'write'} />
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
      </PanelSection>
      <PanelSection
        title="Repositories"
        count={count > 0 ? count : undefined}
        action={
          canAdd && (
            <AddRepository org={org} session={session}>
              {(open) => (
                <Button
                  size="sm"
                  variant="ghost"
                  className="-my-1.5 -mr-2 px-2 text-muted-foreground hover:text-foreground"
                  onClick={open}
                >
                  <Plus aria-hidden />
                  Add repository
                </Button>
              )}
            </AddRepository>
          )
        }
      >
        {count > 0 ? (
          <RepositoryList
            {...{ ...shared, isBusy, repositorySeq }}
            progressOf={(id) => cloneOf(timeline, id)?.notice.progress ?? null}
          />
        ) : (
          <p className="text-muted-foreground">No repository</p>
        )}
      </PanelSection>
      <div className="border-t border-border px-4 py-2 text-sm">
        <OutputsRow {...{ org, session, onShow: onShowOutputs }} />
        <ExpandableRow {...rowOf('details')} label="Details">
          <Details {...{ org, session, isBusy, repositorySeq }} />
        </ExpandableRow>
      </div>
    </div>
  );
}

/** How much came out of the session. What it is has a tab of its own. */
function OutputsRow({
  org,
  session,
  onShow,
}: Pick<OverviewProps, 'org' | 'session'> & { onShow: () => void }) {
  const outputs = useOutputs(org, session.id);
  const artifacts = outputs.data?.artifacts.length ?? 0;
  const pullRequests = repositoriesOf(session).filter(({ pullRequest }) => pullRequest).length;
  const counts = [
    ...(artifacts > 0 ? [counted(artifacts, 'artifact')] : []),
    ...(pullRequests > 0 ? [counted(pullRequests, 'pull request')] : []),
  ];
  return (
    <LinkRow
      icon={Package}
      label="Outputs"
      summary={outputs.isPending ? '' : outputs.isError ? 'Not loaded' : namesOf(counts)}
      onOpen={onShow}
    />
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
