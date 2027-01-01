import type { KeepMachineSignIn, MachineSignIn, Session } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  LoadingLine,
} from '@yoke/ui';
import { useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useKeepMachineSignIn, useMachineSignIns } from '../../api/harness-connectors-queries.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { useOrg } from '../shell/org-context.ts';

/** A sign-in that somebody made by hand on this machine, for all their sessions. */
export function KeepSignIn({ org, session }: { org: string; session: Session }) {
  const [open, setOpen] = useState(false);
  const isRunning = session.machine?.status === 'running';
  return (
    <>
      <div className="grid grid-cols-1 justify-items-start gap-1">
        <Button
          size="sm"
          variant="outline"
          disabled={!isRunning}
          onClick={() => {
            setOpen(true);
          }}
        >
          Use a sign-in in all my sessions
        </Button>
        <p className="text-xs text-muted-foreground">
          For an MCP server that you signed in to in a terminal on this machine.
          {!isRunning && ' The machine has to run for it.'}
        </p>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Use a sign-in in all your sessions</DialogTitle>
            <DialogDescription>
              Sign-ins to MCP servers that {HARNESS_NAMES[session.harness]} has on this machine.
            </DialogDescription>
          </DialogHeader>
          {open && <SignIns org={org} session={session} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function SignIns({ org, session }: { org: string; session: Session }) {
  const { slug } = useOrg();
  const found = useMachineSignIns(org, session.id);
  const keep = useKeepMachineSignIn(org, session.id);
  const harness = HARNESS_NAMES[session.harness];
  if (keep.data) {
    return (
      <>
        <Alert variant="success" title={`${keep.variables.name} is now one of your connectors`}>
          <p>
            This session has it, and you can choose it for any other with {harness}. What its tools may do is
            on{' '}
            <Link
              to="/o/$orgSlug/settings/connectors/$connectorId"
              params={{ orgSlug: slug, connectorId: keep.data.connectorId }}
              className="rounded-sm underline underline-offset-4"
            >
              its page
            </Link>
            .
          </p>
        </Alert>
        <p className="text-sm text-muted-foreground">
          Do not go on with the copy on this machine: many servers end a sign-in that two places renew. Remove{' '}
          {keep.variables.name} from {harness} here, without signing out at the server.
        </p>
      </>
    );
  }
  if (found.isPending) return <LoadingLine>Asking the machine. This can take a moment.</LoadingLine>;
  if (found.isError) {
    return (
      <Alert variant="destructive" title="The machine could not be asked">
        {errorMessage(found.error)}
      </Alert>
    );
  }
  const { items } = found.data;
  if (items.length === 0) {
    return (
      <p className="text-sm">
        There is none on this machine that could be kept. Sign in to the server in a terminal here first, or
        add it among the connectors and sign in there.
      </p>
    );
  }
  return (
    <>
      <p className="text-sm">
        Yoke Plane takes the sign-in that you choose from this machine, and nothing else. It is stored
        encrypted, renewed here, and given to {harness} in your own sessions only. The agent there can read
        what it gets. Check that the address is the one you signed in to.
      </p>
      <ul aria-label="Sign-ins on this machine" className="grid grid-cols-1 gap-3">
        {items.map((signIn) => (
          <li key={keyOf(signIn)} className="flex min-w-0 items-start gap-2">
            <div className="grid min-w-0 flex-1 gap-0.5 text-sm">
              <span className="font-medium wrap-anywhere">{signIn.name}</span>
              <code className="font-mono text-xs text-muted-foreground wrap-anywhere">{signIn.url}</code>
              {signIn.problem && <p className="text-xs text-muted-foreground">{NOT_KEPT[signIn.problem]}</p>}
            </div>
            {!signIn.problem && (
              <Button
                size="sm"
                aria-label={`Use the sign-in to ${signIn.name} in all my sessions`}
                disabled={keep.isPending && !isSame(keep.variables, signIn)}
                loading={keep.isPending && isSame(keep.variables, signIn)}
                onClick={() => {
                  const { name, url, place } = signIn;
                  keep.mutate({ name, url, place });
                }}
              >
                Use it
              </Button>
            )}
          </li>
        ))}
      </ul>
      {keep.isError && (
        <Alert variant="destructive" title="It was not kept">
          {errorMessage(keep.error)}
        </Alert>
      )}
    </>
  );
}

const keyOf = ({ name, url, place }: KeepMachineSignIn) => `${place} ${name} ${url}`;
const isSame = (a: KeepMachineSignIn, b: KeepMachineSignIn) => keyOf(a) === keyOf(b);

const NOT_KEPT: Record<NonNullable<MachineSignIn['problem']>, string> = {
  not_renewable: 'It cannot be kept: the server gave nothing to renew it with, so it ends soon.',
  needs_more: 'It cannot be kept: the server gets more than an address here, for example a header.',
};
