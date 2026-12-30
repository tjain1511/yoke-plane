import type { AccessGrant, AccessRefusal } from '@yoke/contracts';
import { Alert, Button, IconButton, RelativeTime } from '@yoke/ui';
import { CodeXml, SquareTerminal, X } from 'lucide-react';
import { errorMessage } from '../../api/api-error.ts';
import { sentence } from '../../lib/format.ts';
import { DetailsSection } from '../chat/details-section.tsx';
import { useMachine } from './machine-context.ts';

/** Why there is no SSH now. Null: nothing about it is shown. */
export const SSH_REFUSALS: Record<AccessRefusal, string | null> = {
  permission: null,
  not_owner: null,
  disabled: 'SSH is turned off by a setting of your organization or project.',
  port_not_allowed: null,
  public_not_allowed: null,
  session_ended: null,
  machine_not_running: 'The machine is not running. Send a message to start or wake it.',
  not_supported: 'This machine is too old for SSH. The next one of the session can do it.',
  not_configured: null,
};

/** The editor and the shell of the person's own computer, and which of them are let in. */
export function ConnectSection() {
  const machine = useMachine();
  const access = machine?.ports.access.data;
  if (!machine || !access) return null;
  const { ssh, grants } = access;
  const logins = grants.filter(({ kind }) => kind === 'ssh');
  const reason = ssh.refusal && SSH_REFUSALS[ssh.refusal];
  if (!ssh.available && reason === null && logins.length === 0) return null;
  const { close } = machine.ports;
  return (
    <DetailsSection title="Your own programs">
      {ssh.available ? (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              machine.connect({ type: 'editor' });
            }}
          >
            <CodeXml aria-hidden />
            Open in editor
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              machine.connect({ type: 'shell' });
            }}
          >
            <SquareTerminal aria-hidden />
            SSH command
          </Button>
        </div>
      ) : (
        reason !== null && <p className="text-muted-foreground">{reason}</p>
      )}
      {logins.length > 0 && (
        <ul aria-label="Open for SSH" className="grid grid-cols-1 gap-2">
          {logins.map((login) => (
            <Login
              key={login.id}
              login={login}
              ending={close.isPending && close.variables.id === login.id}
              onEnd={() => {
                close.mutate(login);
              }}
            />
          ))}
        </ul>
      )}
      {close.isError && close.variables.kind === 'ssh' && (
        <Alert variant="destructive" title="SSH was not ended">
          {sentence(errorMessage(close.error))}
        </Alert>
      )}
    </DetailsSection>
  );
}

function Login({ login, ending, onEnd }: { login: AccessGrant; ending: boolean; onEnd: () => void }) {
  return (
    <li className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      <span className="mr-auto min-w-0 wrap-anywhere">
        {login.connectedAt === null ? 'SSH, not used yet' : 'SSH, used'}. Opened by{' '}
        {login.user?.displayName ?? 'a former member'} <RelativeTime value={login.createdAt} />
      </span>
      <IconButton label="End SSH" className="size-7" disabled={ending} onClick={onEnd}>
        <X aria-hidden />
      </IconButton>
    </li>
  );
}
