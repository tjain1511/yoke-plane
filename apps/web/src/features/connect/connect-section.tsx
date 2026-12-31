import type { AccessGrant, AccessRefusal } from '@yoke/contracts';
import { Alert, Button, LoadingRows, RelativeTime } from '@yoke/ui';
import { CodeXml, SquareTerminal } from 'lucide-react';
import { useRef } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { formatDateTime, sentence } from '../../lib/format.ts';
import { DetailsSection } from '../chat/details-section.tsx';
import { useOrg } from '../shell/org-context.ts';
import { KeysLink } from './keys-link.tsx';
import { useMachine } from './machine-context.ts';

/** Why there is no SSH now. Null: nothing about it is shown. */
export const SSH_REFUSALS: Record<AccessRefusal, string | null> = {
  permission: null,
  not_owner: null,
  disabled: 'SSH is turned off by a setting of your organization or project.',
  names_off: null,
  port_not_allowed: null,
  public_not_allowed: null,
  session_ended: null,
  machine_not_running: 'The machine is not running. Send a message to start or wake it.',
  not_supported: 'This machine is too old for SSH. The next one of the session can do it.',
  not_configured: null,
};

/** The editor and the shell of the person's own computer, and who can get in with SSH now. */
export function ConnectSection() {
  const machine = useMachine();
  const { slug } = useOrg();
  const list = useRef<HTMLDivElement>(null);
  if (!machine) return null;
  const { access, close, endSsh } = machine.ports;
  if (!access.data) {
    if (!access.isPending) return null;
    return (
      <DetailsSection title="Your own programs">
        <LoadingRows label="Loading who has SSH access" rows={1} />
      </DetailsSection>
    );
  }
  const { ssh, grants } = access.data;
  const logins = grants.filter(({ kind }) => kind === 'ssh');
  const reason = ssh.refusal && SSH_REFUSALS[ssh.refusal];
  if (!ssh.available && reason === null && logins.length === 0) return null;
  // The button goes away with what it ends.
  const toList = () => list.current?.focus();
  const failure =
    close.isError && close.variables.kind === 'ssh' ? close.error : endSsh.isError ? endSsh.error : null;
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
      <div
        ref={list}
        role="group"
        tabIndex={-1}
        aria-label="SSH access"
        className="grid grid-cols-1 gap-3 outline-none"
      >
        {logins.length > 0 ? (
          <ul aria-label="Open for SSH" className="grid grid-cols-1 gap-3">
            {logins.map((login) => (
              <Login
                key={login.id}
                login={login}
                ending={(close.isPending && close.variables.id === login.id) || endSsh.isPending}
                onEnd={() => {
                  close.mutate(login, { onSuccess: toList });
                }}
              />
            ))}
          </ul>
        ) : (
          ssh.available && <p className="text-muted-foreground">Nobody has SSH access now.</p>
        )}
        {logins.length > 1 && (
          <Button
            variant="outline"
            size="sm"
            className="justify-self-start"
            loading={endSsh.isPending}
            onClick={() => {
              endSsh.mutate(undefined, { onSuccess: toList });
            }}
          >
            End all SSH access
          </Button>
        )}
        {logins.some((login) => login.ssh?.by === 'key') && (
          <p className="text-xs text-muted-foreground">
            Ending access with a key cuts its connection, and the key can log in again. Its owner removes it
            under <KeysLink org={slug} />.
          </p>
        )}
      </div>
      {failure && (
        <Alert variant="destructive" title="SSH access was not ended">
          {sentence(errorMessage(failure))}
        </Alert>
      )}
    </DetailsSection>
  );
}

const wayOf = ({ ssh }: AccessGrant): string =>
  ssh?.by === 'key' ? (ssh.key ? `Key ${ssh.key.name}` : 'SSH key') : 'One-time name';

const connectionsOf = ({ ssh, connectedAt }: AccessGrant): string => {
  const count = ssh?.connections ?? 0;
  if (count > 0) return count === 1 ? '1 connection open' : `${String(count)} connections open`;
  return connectedAt === null ? 'Not used yet' : 'Not connected now';
};

function Login({ login, ending, onEnd }: { login: AccessGrant; ending: boolean; onEnd: () => void }) {
  const name = login.user?.displayName ?? 'a former member';
  const way = wayOf(login);
  return (
    <li className="grid gap-1 rounded-md border border-border p-3">
      <div className="flex min-w-0 items-center gap-2">
        <span className="mr-auto min-w-0 font-medium wrap-anywhere">{way}</span>
        <Button
          variant="outline"
          size="sm"
          aria-label={`End access: ${way}, ${name}`}
          loading={ending}
          onClick={onEnd}
        >
          End access
        </Button>
      </div>
      <p className="text-xs text-muted-foreground wrap-anywhere">
        {connectionsOf(login)}
        {login.ssh?.key && (
          <>
            . Fingerprint ends in <span className="font-mono">{login.ssh.key.fingerprintEnd}</span>
          </>
        )}
      </p>
      <p className="text-xs text-muted-foreground wrap-anywhere">
        Opened by {name} <RelativeTime value={login.createdAt} />. Ends {formatDateTime(login.expiresAt)}
      </p>
    </li>
  );
}
