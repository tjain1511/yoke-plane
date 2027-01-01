import type { BackgroundProcess, Session } from '@yoke/contracts';
import { Button, cn, toast } from '@yoke/ui';
import { Globe, Square, SquareTerminal } from 'lucide-react';
import { errorMessage } from '../../api/api-error.ts';
import { useProcesses, useStopProcess } from '../../api/background-queries.ts';
import { formatBytes } from '../../lib/format.ts';
import { Elapsed } from '../chat/activity-card.tsx';
import { AskBefore } from '../chat/activity-controls.tsx';
import { useOpenWorkspace } from '../workspace/open-workspace.ts';

export const PROCESS_LINE = 'flex min-w-0 items-center gap-1 rounded-md pr-1 hover:bg-accent';

/** What the machine still has of earlier turns, and how all of it is stopped. */
export function useLeftRunning(org: string, session: Session, canStop: boolean) {
  const processes = useProcesses(org, session).data?.items ?? [];
  const stop = useStopProcess(org, session.id);
  const left = processes.filter(({ activity }) => activity === null);
  return {
    processes,
    left,
    others: {
      count: canStop ? left.length : 0,
      stop: async () => {
        await Promise.all(left.map(({ id }) => stop.mutateAsync(id)));
      },
    },
  };
}

/** What the machine says about a process, as far as it is worth a word. */
export function processFacts({ cpuPercent, memoryBytes }: BackgroundProcess): string[] {
  return [...(cpuPercent > 0 ? [`${String(cpuPercent)}% CPU`] : []), formatBytes(memoryBytes)];
}

/** To where the pages of the ports can be opened. */
export function PortsLink({ ports }: Pick<BackgroundProcess, 'ports'>) {
  const go = useOpenWorkspace();
  const [first] = ports;
  if (first === undefined) return null;
  const name = ports.length === 1 ? `Port ${String(first)}` : `Ports ${ports.join(', ')}`;
  if (go === null) return <span className="shrink-0 text-xs text-muted-foreground">{name}</span>;
  return (
    <Button
      size="sm"
      variant="ghost"
      className="max-w-32 min-w-0 shrink"
      aria-label={`${name}: show in Access`}
      onClick={() => {
        go({ view: 'access' });
      }}
    >
      <Globe aria-hidden />
      <span className="truncate">{ports.length === 1 ? String(first) : `${String(ports.length)} ports`}</span>
    </Button>
  );
}

/** Something that no agent knows of any more. Nobody but the machine can say what it does. */
export function ProcessLine({
  org,
  sessionId,
  process,
  canStop,
}: {
  org: string;
  sessionId: string;
  process: BackgroundProcess;
  canStop: boolean;
}) {
  const stop = useStopProcess(org, sessionId);
  const { id, command, startedAt } = process;
  return (
    <li className={cn(PROCESS_LINE, 'px-2 pr-1')}>
      <div className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-1.5">
        <SquareTerminal aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="truncate font-mono text-xs leading-5" title={command}>
            <span className="sr-only">Process: </span>
            {command}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {['Left running', ...processFacts(process)].join(' · ')}
          </span>
        </span>
        <Elapsed startedAt={startedAt} endedAt={null} />
      </div>
      <PortsLink ports={process.ports} />
      {canStop && (
        <AskBefore
          title="Stop this process?"
          description={
            <>
              <code className="font-mono text-xs">{command}</code> and everything that it started will end.
              What it has not saved is lost.
            </>
          }
          action="Stop it"
          onConfirm={() => {
            stop.mutate(id, {
              onError: (error) => {
                toast({
                  ...{ variant: 'destructive', title: 'It was not stopped' },
                  description: errorMessage(error),
                });
              },
            });
          }}
        >
          <Button size="sm" variant="ghost" aria-label={`Stop ${command}`} loading={stop.isPending}>
            {!stop.isPending && <Square aria-hidden />}
            Stop
          </Button>
        </AskBefore>
      )}
    </li>
  );
}
