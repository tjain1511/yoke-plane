import type { AccessGrant, AccessState, OpenPage, Session } from '@yoke/contracts';
import { Alert, Button, CopyButton, Field, IconButton, Input, RelativeTime } from '@yoke/ui';
import { ChevronUp, ExternalLink, Plus, X } from 'lucide-react';
import { type SubmitEvent, useId, useRef, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { sessionPath } from '../../api/client.ts';
import { sentence } from '../../lib/format.ts';
import { DetailsSection } from '../chat/details-section.tsx';
import { allowedHint, PAGE_REFUSALS, portProblem } from './port-texts.ts';
import type { Pages } from './use-pages.ts';

interface PortsSectionProps {
  org: string;
  session: Session;
  ports: Pages;
}

/** What listens on the machine of a session, opened in tabs of this browser. */
export function PortsSection({
  org,
  session,
  ports: { access, pages, ended, open, close },
}: PortsSectionProps) {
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
      <DetailsSection title="Ports">
        <p className="text-muted-foreground">
          The ports could not be loaded. {sentence(errorMessage(access.error))}
        </p>
      </DetailsSection>
    );
  }
  return (
    <DetailsSection title="Ports">
      <div
        ref={list}
        role="group"
        tabIndex={-1}
        aria-label="Open ports"
        className="grid grid-cols-1 gap-3 outline-none"
      >
        {pages.length > 0 ? (
          <ul className="grid grid-cols-1 gap-3">
            {pages.map((page) => (
              <OpenPort
                key={page.id}
                page={page}
                address={`${sessionPath(org, session.id)}/pages/${page.id}/open`}
                closing={close.isPending && close.variables.id === page.id}
                onClose={() => {
                  // The button goes away with its port.
                  close.mutate(page, { onSuccess: () => list.current?.focus() });
                }}
              />
            ))}
          </ul>
        ) : (
          refusal === null && (
            <p className="text-muted-foreground">
              No port is open. Open one to see in this browser what a server on the machine shows.
            </p>
          )
        )}
        {ended.map(({ grant, why }) => (
          <Alert key={grant.id} variant="warning" title={`${nameOf(grant)} is no longer open`}>
            {why}
          </Alert>
        ))}
        {close.isError && (
          <Alert variant="destructive" title="The port was not closed">
            {sentence(errorMessage(close.error))}
          </Alert>
        )}
      </div>
      {refusal === null ? (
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
        <p role="status" className="text-muted-foreground">
          {PAGE_REFUSALS[refusal]}
        </p>
      )}
    </DetailsSection>
  );
}

const nameOf = ({ port, label }: AccessGrant) =>
  label === null ? `Port ${String(port)}` : `${label} (port ${String(port)})`;

interface OpenPortProps {
  page: AccessGrant;
  /** On this site. Leads to the page with a new ticket each time. */
  address: string;
  closing: boolean;
  onClose: () => void;
}

function OpenPort({ page, address, closing, onClose }: OpenPortProps) {
  const name = nameOf(page);
  return (
    <li className="grid gap-1 rounded-md border border-border p-3">
      <div className="flex min-w-0 items-center gap-1">
        {page.openedHere ? (
          <a
            href={address}
            target="_blank"
            rel="noopener noreferrer"
            className="mr-auto inline-flex min-w-0 items-center gap-1.5 rounded-sm font-medium underline underline-offset-4"
          >
            <span className="min-w-0 wrap-anywhere">{name}</span>
            <ExternalLink aria-hidden className="size-3.5 shrink-0" />
            <span className="sr-only">Opens in a new tab</span>
          </a>
        ) : (
          <span className="mr-auto min-w-0 font-medium wrap-anywhere">{name}</span>
        )}
        {page.openedHere && (
          <CopyButton value={new URL(address, location.href).href} label={`Copy the address of ${name}`} />
        )}
        <IconButton label={`Close ${name}`} className="size-7" disabled={closing} onClick={onClose}>
          <X aria-hidden />
        </IconButton>
      </div>
      <p className="text-xs text-muted-foreground wrap-anywhere">
        Opened by {page.user?.displayName ?? 'a former member'} <RelativeTime value={page.createdAt} />
        {!page.openedHere && ', in another browser. It can be seen only there.'}
      </p>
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
        {[
          allowedHint(access.allowedPorts),
          'For servers on the machine that speak HTTP. Only this browser can see the page.',
        ]
          .filter(Boolean)
          .join('. ')}
      </p>
      <Button type="submit" size="sm" variant="outline" className="justify-self-start" loading={pending}>
        Open port
      </Button>
    </form>
  );
}
