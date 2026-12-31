import type { SshOpened } from '@yoke/contracts';
import {
  Alert,
  Button,
  CopyButton,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Skeleton,
} from '@yoke/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SquareArrowOutUpRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { queryKeys } from '../../api/queries.ts';
import { formatDateTime, sentence } from '../../lib/format.ts';
import { useServices } from '../../services.tsx';
import type { SshTarget } from './machine-context.ts';
import { editorLink, forwardCommand, shellCommand } from './ssh-commands.ts';

interface SshDialogProps {
  org: string;
  sessionId: string;
  target: SshTarget;
  onClose: () => void;
}

const TITLES: Record<SshTarget['type'], string> = {
  editor: 'Open in your editor',
  shell: 'Connect with SSH',
  port: 'Use the port on your computer',
};

/** Opens a way in for the programs of the person, and says how to use it. */
export function SshDialog({ org, sessionId, target, onClose }: SshDialogProps) {
  const { api } = useServices();
  const queryClient = useQueryClient();
  const ssh = useMutation({
    mutationFn: () => api.openSsh(org, sessionId),
    onSuccess: (opened) => {
      if (target.type === 'editor') window.location.assign(editorLink(opened));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.access(org, sessionId) }),
  });
  const { mutate } = ssh;
  // Once for each time it is shown, also when React mounts it twice.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    mutate();
  }, [mutate]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{TITLES[target.type]}</DialogTitle>
          <DialogDescription>
            {target.type === 'port'
              ? `Run this on your computer. While it runs, http://localhost:${String(target.port)} is the port of the machine.`
              : 'Your own programs reach the machine through this installation, in the directory of the session.'}
          </DialogDescription>
        </DialogHeader>
        {ssh.data ? (
          <Ways opened={ssh.data} target={target} />
        ) : ssh.isError ? (
          <Alert variant="destructive" title="SSH could not be opened">
            {sentence(errorMessage(ssh.error))}
          </Alert>
        ) : (
          <div role="status" className="grid gap-2">
            <span className="sr-only">Opening the way in</span>
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Ways({ opened, target }: { opened: SshOpened; target: SshTarget }) {
  const { grant, server } = opened;
  return (
    <div className="grid grid-cols-1 gap-4 text-sm">
      {target.type === 'editor' && (
        <div className="grid justify-items-start gap-2">
          <p>
            VS Code opens now, if it is installed with its Remote - SSH extension. The first time, it asks at
            the top of its window whether to go on to a server with the fingerprint below: choose Continue.
            Without an answer it does not connect.
          </p>
          <Button asChild variant="outline" size="sm">
            <a href={editorLink(opened)}>
              <SquareArrowOutUpRight aria-hidden />
              Open VS Code again
            </a>
          </Button>
        </div>
      )}
      <Command
        name={target.type === 'port' ? 'Command' : 'In a terminal'}
        value={target.type === 'port' ? forwardCommand(opened, target.port) : shellCommand(opened)}
      />
      <dl className="grid gap-1 text-xs text-muted-foreground">
        <dt>Fingerprint of the server</dt>
        <dd className="font-mono wrap-anywhere text-foreground">{server.hostKey.fingerprint}</dd>
      </dl>
      <p className="text-xs text-muted-foreground">
        The name in it lets anybody in who has it, so keep it to yourself. It works until{' '}
        {formatDateTime(grant.expiresAt)}, or until you end it in the session details, sign out, or the
        machine stops.
      </p>
    </div>
  );
}

function Command({ name, value }: { name: string; value: string }) {
  return (
    <div className="grid grid-cols-1 gap-1">
      <span className="text-xs text-muted-foreground">{name}</span>
      <div className="flex min-w-0 items-start gap-1 rounded-md border border-border bg-muted py-1 pr-1 pl-3">
        <code className="min-w-0 flex-1 py-1.5 font-mono text-xs wrap-anywhere">{value}</code>
        <CopyButton value={value} label="Copy the command" />
      </div>
    </div>
  );
}
