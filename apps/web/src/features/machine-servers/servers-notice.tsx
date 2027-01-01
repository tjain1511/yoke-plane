import type { MachineServer } from '@yoke/contracts';
import { Button, toast } from '@yoke/ui';
import { errorMessage } from '../../api/api-error.ts';
import { useMachineServers, usePutRepositoryServers } from '../../api/machine-servers-queries.ts';
import { useChat } from '../chat/chat-context.ts';
import { useOrg } from '../shell/org-context.ts';
import { signInSteps } from './texts.ts';

/** How a sign-in on the machine is done, for as long as the line can be read. */
export function SignInHint({ servers }: { servers: readonly MachineServer[] }) {
  const { session } = useChat();
  const [first] = servers.filter(({ state }) => state === 'needs_sign_in');
  const steps = first && signInSteps(session.harness, first.name);
  return steps ? (
    <>
      {' '}
      In a terminal on the machine: <code className="font-mono">{steps.command}</code>
      {steps.then}
    </>
  ) : null;
}

/** What was offered can be enabled from here, until somebody did or the repository changed it. */
export function EnableOffered({ servers }: { servers: readonly MachineServer[] }) {
  const { slug } = useOrg();
  const { session, access } = useChat();
  const view = useMachineServers(slug, session).data;
  const put = usePutRepositoryServers(slug, session.id);
  const offered = (view?.servers ?? []).filter(
    ({ state, digest }) => state === 'offered' && servers.some((server) => server.digest === digest),
  );
  if (access !== 'write' || session.status !== 'open' || offered.length === 0) return null;
  const commands = offered.map(({ name, target }) => `${name}: ${target}`);
  return (
    <span className="mt-1.5 grid justify-items-center gap-1.5">
      {commands.map((command) => (
        <code key={command} className="font-mono whitespace-pre-wrap wrap-anywhere">
          {command}
        </code>
      ))}
      <Button
        size="sm"
        variant="outline"
        loading={put.isPending}
        onClick={() => {
          put.mutate(
            { digests: offered.map(({ digest }) => digest), enabled: true },
            {
              onError: (error) => {
                const description = errorMessage(error);
                toast({ variant: 'destructive', title: 'Nothing was enabled', description });
              },
            },
          );
        }}
      >
        {offered.length === 1 ? 'Enable it for this session' : 'Enable them for this session'}
      </Button>
    </span>
  );
}
