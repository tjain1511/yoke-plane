import type { MachineServer, MachineServersView, Session } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Button, cn, toast } from '@yoke/ui';
import type { ReactNode } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { usePutRepositoryServers, useRemoveMachineServer } from '../../api/machine-servers-queries.ts';
import { AskBefore } from '../chat/activity-controls.tsx';
import { useOrg } from '../shell/org-context.ts';
import { hasProblem, signInSteps, stateText } from './texts.ts';

const failed = (title: string) => (error: Error) => {
  toast({ variant: 'destructive', title, description: errorMessage(error) });
};

interface MachineServersProps {
  org: string;
  session: Session;
  canChange: boolean;
  view: MachineServersView;
}

/** What the harness has in its own configuration on the machine, next to the connectors. */
export function MachineServers({ org, session, canChange, view }: MachineServersProps) {
  const { slug } = useOrg();
  const added = view.servers.filter(({ origin }) => origin !== 'repository');
  const offered = view.servers.filter(({ origin }) => origin === 'repository');
  return (
    <>
      {added.length > 0 && (
        <Group
          title="Added on this machine"
          note={
            <>
              They are in the configuration of the harness on this machine. A new machine starts without them.
              For one that follows you to every session, use a{' '}
              <Link
                to="/o/$orgSlug/settings/connectors"
                params={{ orgSlug: slug }}
                className="rounded-sm underline underline-offset-4"
              >
                connector
              </Link>
              .
            </>
          }
        >
          {added.map((server) => (
            <Line key={`${server.origin} ${server.name}`} server={server} harness={session.harness}>
              {canChange && view.live && <Remove {...{ org, session, server }} />}
            </Line>
          ))}
        </Group>
      )}
      {offered.length > 0 && (
        <Group
          title="From the repository"
          note="A file of the repository names them. One that you enable can run programs on the machine. It is asked about again when its definition changes."
        >
          {offered.map((server) => (
            <Line key={server.name} server={server} harness={session.harness}>
              {canChange && <Enable {...{ org, session, server }} />}
            </Line>
          ))}
        </Group>
      )}
    </>
  );
}

const Group = ({ title, note, children }: { title: string; note: ReactNode; children: ReactNode }) => (
  <section aria-label={title} className="grid grid-cols-1 gap-2">
    <h5 className="text-xs font-medium text-muted-foreground">{title}</h5>
    <ul aria-label={title} className="grid grid-cols-1 gap-2">
      {children}
    </ul>
    <p className="text-xs text-muted-foreground">{note}</p>
  </section>
);

function Line({
  server,
  harness,
  children,
}: {
  server: MachineServer;
  harness: Session['harness'];
  children: ReactNode;
}) {
  const { name, target, state } = server;
  const steps = state === 'needs_sign_in' ? signInSteps(harness, name) : undefined;
  return (
    <li className="flex min-w-0 items-start gap-2">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="font-medium wrap-anywhere">{name}</span>
        {target !== '' && (
          <code className="font-mono text-xs whitespace-pre-wrap text-muted-foreground wrap-anywhere">
            {target}
          </code>
        )}
        <span className={cn('text-xs wrap-anywhere', !hasProblem(server) && 'text-muted-foreground')}>
          {stateText(server)}
          {steps && (
            <>
              . In a terminal on the machine: <code className="font-mono">{steps.command}</code>
              {steps.then}
            </>
          )}
        </span>
      </div>
      {children}
    </li>
  );
}

type ActionProps = Pick<MachineServersProps, 'org' | 'session'> & { server: MachineServer };

function Remove({ org, session, server: { name, origin } }: ActionProps) {
  const remove = useRemoveMachineServer(org, session.id);
  if (origin === 'repository') return null;
  return (
    <AskBefore
      title={`Remove ${name}?`}
      description="The harness on this machine forgets this MCP server and its sign-in."
      action="Remove it"
      onConfirm={() => {
        remove.mutate({ name, origin }, { onError: failed('It was not removed') });
      }}
    >
      <Button size="sm" variant="ghost" aria-label={`Remove ${name}`} loading={remove.isPending}>
        Remove
      </Button>
    </AskBefore>
  );
}

/** A server of a repository is used only when the owner of the session says so. */
function Enable({ org, session, server: { name, digest, state } }: ActionProps) {
  const put = usePutRepositoryServers(org, session.id);
  if (state === 'refused' || state === 'shadowed') return null;
  const enabled = state !== 'offered';
  return (
    <Button
      size="sm"
      variant={enabled ? 'ghost' : 'outline'}
      aria-label={`${enabled ? 'Disable' : 'Enable'} ${name}`}
      loading={put.isPending}
      onClick={() => {
        put.mutate(
          { digests: [digest], enabled: !enabled },
          { onError: failed(enabled ? 'It was not disabled' : 'It was not enabled') },
        );
      }}
    >
      {enabled ? 'Disable' : 'Enable'}
    </Button>
  );
}
