import type { AccessGrant, AccessState, ListeningPort, OpenPage } from '@yoke/contracts';
import {
  Alert,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  cn,
  CopyButton,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  IconButton,
  Input,
  RelativeTime,
} from '@yoke/ui';
import {
  ChevronUp,
  Ellipsis,
  ExternalLink,
  Globe,
  Lock,
  Plus,
  QrCode,
  SquareTerminal,
  X,
} from 'lucide-react';
import { type SubmitEvent, useId, useRef, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { sentence } from '../../lib/format.ts';
import { WhenRunning } from '../panel/machine-notice.tsx';
import { PanelSection } from '../panel/panel-section.tsx';
import { useMachine } from '../connect/machine-context.ts';
import { useOrg } from '../shell/org-context.ts';
import { allowedHint, isAllowed, PAGE_REFUSALS, portProblem } from './port-texts.ts';
import { QrDialog } from './qr-dialog.tsx';
import type { Pages } from './use-pages.ts';

interface PortsSectionProps {
  ports: Pages;
}

/** What listens on the machine of a session, at addresses of this installation. */
export function PortsSection({ ports }: PortsSectionProps) {
  const { access, pages, listening, ended, open, close, change, visit } = ports;
  const [adding, setAdding] = useState(false);
  const formId = useId();
  const list = useRef<HTMLDivElement>(null);
  const refusal = access.data?.page.refusal ?? null;
  if (refusal !== null && PAGE_REFUSALS[refusal] === null) return null;
  // Admins see a session of somebody else. Only what is open there concerns them.
  if (refusal === 'not_owner' && pages.length === 0 && ended.length === 0) return null;
  if (!access.data) {
    if (!access.isError) return null;
    return (
      <PanelSection title="Ports">
        <p className="text-muted-foreground">
          The ports could not be loaded. {sentence(errorMessage(access.error))}
        </p>
      </PanelSection>
    );
  }
  const { allowedPorts } = access.data;
  // Those that can be opened, and are not yet.
  const found =
    refusal === null
      ? listening.filter(
          ({ port }) => isAllowed(port, allowedPorts) && !pages.some((page) => page.port === port),
        )
      : [];
  return (
    <PanelSection title="Ports">
      <div
        ref={list}
        role="group"
        tabIndex={-1}
        aria-label="Open ports"
        className="grid grid-cols-1 gap-3 outline-none"
      >
        {pages.length + found.length > 0 ? (
          <ul className="grid grid-cols-1 gap-3">
            {pages.map((page) => (
              <OpenPort
                key={page.id}
                page={page}
                program={listening.find(({ port }) => port === page.port)}
                mayBePublic={access.data.publicPages}
                changing={change.isPending && change.variables.id === page.id}
                onChange={(isPublic) => {
                  change.mutate({ id: page.id, isPublic });
                }}
                closing={close.isPending && close.variables.id === page.id}
                onClose={() => {
                  // The button goes away with its port.
                  close.mutate(page, { onSuccess: () => list.current?.focus() });
                }}
              />
            ))}
            {found.map((one) => (
              <FoundPort
                key={one.port}
                found={one}
                opening={open.isPending && open.variables.port === one.port}
                onOpen={() => {
                  visit(one.port);
                }}
              />
            ))}
          </ul>
        ) : (
          refusal === null && (
            <p className="text-muted-foreground">
              No port is open. A server that starts on the machine shows up here by itself.
            </p>
          )
        )}
        {ended.map(({ grant, why }) => (
          <Alert key={grant.id} variant="warning" title={`${nameOf(grant)} is no longer open`}>
            {why}
          </Alert>
        ))}
        {change.isError && (
          <Alert variant="destructive" title="The port was not changed">
            {sentence(errorMessage(change.error))}
          </Alert>
        )}
        {close.isError && close.variables.kind === 'page' && (
          <Alert variant="destructive" title="The port was not closed">
            {sentence(errorMessage(close.error))}
          </Alert>
        )}
      </div>
      {refusal === 'machine_not_running' ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button variant="outline" size="sm" disabled>
            <Plus aria-hidden />
            Add a port
          </Button>
          <WhenRunning />
        </div>
      ) : refusal === null ? (
        <>
          <Button
            variant="outline"
            size="sm"
            className="justify-self-start"
            aria-expanded={adding}
            aria-controls={adding ? formId : undefined}
            onClick={() => {
              setAdding(!adding);
            }}
          >
            {adding ? <ChevronUp aria-hidden /> : <Plus aria-hidden />}
            Add a port
          </Button>
          {adding && (
            <OpenForm
              id={formId}
              access={access.data}
              pending={open.isPending}
              error={open.isError ? sentence(errorMessage(open.error)) : undefined}
              onOpen={(body, done) => {
                open.mutate(body, { onSuccess: done });
              }}
            />
          )}
        </>
      ) : (
        // An ended port says the same already.
        !ended.some(({ why }) => why === PAGE_REFUSALS[refusal]) && (
          <p role="status" className="text-muted-foreground">
            {PAGE_REFUSALS[refusal]}
          </p>
        )
      )}
    </PanelSection>
  );
}

const nameOf = ({ port, label }: AccessGrant) =>
  label === null ? `Port ${String(port)}` : `${label} (port ${String(port)})`;

/** A server that nobody opened yet. */
function FoundPort({
  found: { port, process },
  opening,
  onOpen,
}: {
  found: ListeningPort;
  opening: boolean;
  onOpen: () => void;
}) {
  return (
    <li className="flex min-w-0 arrive items-center gap-2">
      <span className="mr-auto min-w-0 wrap-anywhere">
        <span className="font-medium">Port {port}</span>
        {process !== null && <span className="text-muted-foreground"> {process}</span>}
      </span>
      <Button
        size="sm"
        variant="outline"
        aria-label={`Open port ${String(port)}`}
        loading={opening}
        onClick={onOpen}
      >
        Open
      </Button>
    </li>
  );
}

interface OpenPortProps {
  page: AccessGrant;
  /** What listens there now, if anything. */
  program: ListeningPort | undefined;
  mayBePublic: boolean;
  changing: boolean;
  onChange: (isPublic: boolean) => void;
  closing: boolean;
  onClose: () => void;
}

function OpenPort({ page, program, mayBePublic, changing, onChange, closing, onClose }: OpenPortProps) {
  const { address } = page;
  const isSilent = page.listens === false;
  // One that somebody opened by its number may get its server any moment, and says so itself until then.
  const isLinked = address !== null && !(isSilent && page.followsServer);
  const name = nameOf(page);
  const machine = useMachine();
  const { me } = useOrg();
  const [shown, setShown] = useState<'qr' | 'public' | null>(null);
  const hide = () => {
    setShown(null);
  };
  const canForward = machine?.ports.access.data?.ssh.available === true && page.port !== null;
  return (
    <li className="grid gap-0.5">
      <div className="flex min-w-0 items-center gap-1">
        {isLinked ? (
          <a
            href={address}
            target="_blank"
            rel="noopener noreferrer"
            className="touch-target relative mr-auto inline-flex min-w-0 items-center gap-1.5 rounded-sm font-medium underline underline-offset-4"
          >
            <span className="min-w-0 wrap-anywhere">{name}</span>
            <ExternalLink aria-hidden className="size-3.5 shrink-0" />
            <span className="sr-only">
              {isSilent ? 'Nothing listens on it now. Opens in a new tab' : 'Opens in a new tab'}
            </span>
          </a>
        ) : (
          <span
            className={cn('mr-auto min-w-0 font-medium wrap-anywhere', isSilent && 'text-muted-foreground')}
          >
            {name}
          </span>
        )}
        {address !== null && <CopyButton value={address} label={`Copy the address of ${name}`} />}
        {address !== null && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={`More for ${name}`} className="size-7" disabled={changing}>
                <Ellipsis aria-hidden />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                onSelect={() => {
                  setShown('qr');
                }}
              >
                <QrCode aria-hidden />
                Show a QR code
              </DropdownMenuItem>
              {canForward && (
                <DropdownMenuItem
                  onSelect={() => {
                    machine.connect({ type: 'port', port: page.port ?? 0 });
                  }}
                >
                  <SquareTerminal aria-hidden />
                  Use it on your computer…
                </DropdownMenuItem>
              )}
              {page.public ? (
                <DropdownMenuItem
                  onSelect={() => {
                    onChange(false);
                  }}
                >
                  <Lock aria-hidden />
                  Make it private
                </DropdownMenuItem>
              ) : (
                mayBePublic &&
                !isSilent && (
                  <DropdownMenuItem
                    onSelect={() => {
                      setShown('public');
                    }}
                  >
                    <Globe aria-hidden />
                    Make it public…
                  </DropdownMenuItem>
                )
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <IconButton label={`Close ${name}`} className="size-7" disabled={closing} onClick={onClose}>
          <X aria-hidden />
        </IconButton>
      </div>
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        {page.public ? (
          <Globe aria-hidden className="mt-px size-3.5 shrink-0 text-warning" />
        ) : (
          <Lock aria-hidden className="mt-px size-3.5 shrink-0" />
        )}
        <span className="min-w-0 wrap-anywhere">
          <span
            title={
              page.public
                ? 'Everybody who has the address can use it.'
                : 'Only people who may use this machine, after they sign in.'
            }
          >
            {page.public ? 'Public' : 'Private'}
          </span>
          {isSilent && ' · Not listening'}
          {program?.process != null && ` · ${program.process}`}
          {' · '}
          {page.user?.id !== me.user.id && `${page.user?.displayName ?? 'a former member'}, `}
          <RelativeTime value={page.createdAt} />
        </span>
      </p>
      {shown === 'qr' && address !== null && (
        <QrDialog name={name} address={address} isPublic={page.public} onClose={hide} />
      )}
      {shown === 'public' && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) hide();
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Make {name} public?</AlertDialogTitle>
              <AlertDialogDescription>
                Everybody who has the address can then use what runs there, without signing in, until you make
                it private again or close it.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it private</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  onChange(true);
                }}
              >
                Make it public
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </li>
  );
}

interface OpenFormProps {
  id: string;
  access: AccessState;
  pending: boolean;
  error: string | undefined;
  onOpen: (body: OpenPage, done: () => void) => void;
}

function OpenForm({ id, access, pending, error, onOpen }: OpenFormProps) {
  const [port, setPort] = useState('');
  const [label, setLabel] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const found = portProblem(port.trim(), access.allowedPorts);
    setProblem(found);
    if (found !== null || pending) return;
    const name = label.trim();
    onOpen({ port: Number(port), ...(name !== '' && { label: name }) }, () => {
      setPort('');
      setLabel('');
    });
  };
  return (
    <form id={id} noValidate className="grid grid-cols-1 gap-3" onSubmit={submit}>
      <div className="grid grid-cols-[6rem_1fr] items-start gap-3">
        <Field label="Port" required>
          <Input
            inputMode="numeric"
            autoComplete="off"
            placeholder="3000"
            maxLength={5}
            value={port}
            aria-invalid={problem !== null}
            onChange={(event) => {
              setPort(event.target.value);
              setProblem(null);
            }}
          />
        </Field>
        <Field label="Label (optional)">
          <Input
            autoComplete="off"
            placeholder="Preview"
            maxLength={60}
            value={label}
            onChange={(event) => {
              setLabel(event.target.value);
            }}
          />
        </Field>
      </div>
      {(problem ?? error) && (
        <p role="alert" className="text-xs text-destructive">
          {problem ?? error}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {[allowedHint(access.allowedPorts), 'For servers on the machine that speak HTTP']
          .filter(Boolean)
          .join('. ')}
      </p>
      <Button type="submit" size="sm" variant="outline" className="justify-self-start" loading={pending}>
        Open port
      </Button>
    </form>
  );
}
