import { type GitAppView, type GitHostKind, PutGitApp } from '@yoke/contracts';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CodeBlock,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  RelativeTime,
  SecretInput,
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from '@yoke/ui';
import { useState } from 'react';
import { errorMessage, invalidFields } from '../../api/api-error.ts';
import { useGitAccounts, useGitApp, usePutGitApp, useRemoveGitApp } from '../../api/git-queries.ts';
import { sentence } from '../../lib/format.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { type Fact, Facts } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';

/** What has to be set when the App is registered. */
const REGISTER: Fact[] = [
  { name: 'Expire user authorization tokens', value: 'On' },
  { name: 'Webhook', value: 'Off. It is not needed.' },
  { name: 'Repository permissions', value: 'Contents: read and write. Metadata: read-only.' },
  { name: 'Where it can be installed', value: 'Any account, if people have repositories in several.' },
];

export function GitAppCard({ host, name }: { host: GitHostKind; name: string }) {
  const { slug } = useOrg();
  const app = useGitApp(slug, host);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{name} App</CardTitle>
        <CardDescription>
          With an App, people connect with one click and choose which repositories it may reach. Its tokens
          for a machine reach one repository and end after hours.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4">
        <Loaded query={app} failure="The App could not be loaded" headingAs="h3">
          {(view) => <AppDetails host={host} name={name} view={view} />}
        </Loaded>
      </CardContent>
    </Card>
  );
}

function AppDetails({ host, name, view }: { host: GitHostKind; name: string; view: GitAppView }) {
  const [open, setOpen] = useState<'form' | 'remove' | null>(null);
  const { app, callbackUrl, installationHasApp } = view;
  const close = () => {
    setOpen(null);
  };
  return (
    <>
      {app ? (
        <Facts
          label={`${name} App`}
          facts={[
            { name: 'App', value: app.slug },
            { name: 'Client ID', value: <code className="font-mono text-xs">{app.clientId}</code> },
            { name: 'Client secret', value: 'Stored' },
            { name: 'Changed', value: <RelativeTime value={app.updatedAt} /> },
          ]}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {installationHasApp
            ? 'The App of this installation is used. You can enter one of your own instead.'
            : 'None was entered yet.'}
        </p>
      )}
      <CodeBlock title="Callback URL to register" code={callbackUrl} wrap />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setOpen('form');
          }}
        >
          {app ? 'Change the App' : 'Enter an App'}
        </Button>
        {app && (
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive"
            onClick={() => {
              setOpen('remove');
            }}
          >
            Remove the App
          </Button>
        )}
      </div>
      {open === 'form' && <AppDialog host={host} name={name} view={view} onClose={close} />}
      {open === 'remove' && <RemoveAppDialog host={host} name={name} onClose={close} />}
    </>
  );
}

type AppField = keyof PutGitApp;
const PROBLEMS: Partial<Record<AppField, string>> = { clientSecret: 'Enter the client secret.' };

function AppDialog({
  host,
  name,
  view: { app, callbackUrl },
  onClose,
}: {
  host: GitHostKind;
  name: string;
  view: GitAppView;
  onClose: () => void;
}) {
  const { slug: org } = useOrg();
  const put = usePutGitApp(org, host);
  const [slug, setSlug] = useState(app?.slug ?? '');
  const [clientId, setClientId] = useState(app?.clientId ?? '');
  const [clientSecret, setClientSecret] = useState('');
  const [problems, setProblems] = useState<Partial<Record<AppField, string>>>({});
  const keepsSecret = clientId.trim() === app?.clientId;

  const show = (issues: { path: string; message: string }[]) => {
    const found: Partial<Record<AppField, string>> = {};
    for (const { path, message } of issues) {
      if (path === 'slug' || path === 'clientId' || path === 'clientSecret')
        found[path] ??= sentence(message);
    }
    setProblems(found);
  };
  const submit = () => {
    const secret = clientSecret.trim();
    if (secret === '' && !keepsSecret) {
      setProblems({ clientSecret: PROBLEMS.clientSecret ?? '' });
      return;
    }
    const parsed = PutGitApp.safeParse({ slug, clientId, ...(secret !== '' && { clientSecret: secret }) });
    if (!parsed.success) {
      show(parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })));
      return;
    }
    setProblems({});
    // Whatever comes of it, the secret does not stay in the page.
    setClientSecret('');
    void put.run(parsed.data, {
      onSuccess: () => {
        toast({ variant: 'success', title: 'The App was saved' });
        onClose();
      },
      onError: (error) => {
        show(invalidFields(error));
      },
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <DialogContent>
        <form
          noValidate
          className="grid grid-cols-1 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!put.isPending) submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{name} App</DialogTitle>
            <DialogDescription>
              Register an App at {name} with these values, then enter what it shows.
            </DialogDescription>
          </DialogHeader>
          <CodeBlock title="Callback URL" code={callbackUrl} wrap />
          <Facts label="Values to register" facts={REGISTER} />
          <Field
            label="Name in the address of the App"
            hint="The last part of its public link: github.com/apps/…"
            required
            error={problems.slug}
          >
            <Input
              autoComplete="off"
              spellCheck={false}
              value={slug}
              onChange={(event) => {
                setSlug(event.target.value);
              }}
            />
          </Field>
          <Field label="Client ID" hint="Not the App ID." required error={problems.clientId}>
            <Input
              autoComplete="off"
              spellCheck={false}
              value={clientId}
              onChange={(event) => {
                setClientId(event.target.value);
              }}
            />
          </Field>
          <Field
            label="Client secret"
            hint={
              keepsSecret
                ? 'Leave it empty to keep the stored one.'
                : 'It is stored encrypted and never shown again.'
            }
            required={!keepsSecret}
            error={problems.clientSecret}
          >
            <SecretInput
              value={clientSecret}
              onChange={(event) => {
                setClientSecret(event.target.value);
              }}
            />
          </Field>
          {app && !keepsSecret && (
            <Alert variant="warning" title="Everybody has to connect again">
              Accounts that were connected with the App before stop working at once.
            </Alert>
          )}
          {put.error !== null && Object.keys(problems).length === 0 && (
            <Alert variant="destructive" title="The App was not saved">
              {errorMessage(put.error)}
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={put.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RemoveAppDialog({ host, name, onClose }: { host: GitHostKind; name: string; onClose: () => void }) {
  const { slug } = useOrg();
  const remove = useRemoveGitApp(slug, host);
  return (
    <ConfirmDialog
      title={`Remove the ${name} App?`}
      action="Remove"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(undefined, {
          onSuccess: () => {
            toast({ variant: 'success', title: 'The App was removed' });
            onClose();
          },
        });
      }}
    >
      Accounts that were connected with it stop working at once: sessions can no longer fetch or push with
      them. The App itself stays at {name} until you delete it there.
    </ConfirmDialog>
  );
}

/** Who is connected. Administrators never see a token, and cannot use the account of somebody else. */
export function ConnectedPeople() {
  const { slug } = useOrg();
  const accounts = useGitAccounts(slug, 'all');
  return (
    <section className="grid grid-cols-1 gap-3">
      <div className="grid gap-1">
        <h2 className="text-base font-semibold">Who is connected</h2>
        <p className="text-sm text-muted-foreground">Everybody uses only their own account.</p>
      </div>
      <Loaded query={accounts} failure="The accounts could not be loaded" headingAs="h3">
        {({ items }) => (
          <Table label="Who is connected">
            <TableHeader>
              <TableRow>
                {['Person', 'Account', 'With', 'Connected', 'Status'].map((column) => (
                  <TableHead key={column} scope="col">
                    {column}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.length === 0 && <TableEmpty colSpan={5}>Nobody has connected an account.</TableEmpty>}
              {items.map(({ id, user, login, auth, createdAt, status }) => (
                <TableRow key={id}>
                  <TableCell className="@max-xl/table:font-medium">
                    {user?.displayName ?? 'Not a member any more'}
                  </TableCell>
                  <TableCell label="Account">{login}</TableCell>
                  <TableCell label="With" className="whitespace-nowrap">
                    {auth === 'app' ? 'App' : 'Access token'}
                  </TableCell>
                  <TableCell label="Connected" className="whitespace-nowrap">
                    <RelativeTime value={createdAt} />
                  </TableCell>
                  <TableCell label="Status">
                    <Badge variant={status === 'connected' ? 'success' : 'warning'}>
                      {status === 'connected' ? 'Connected' : 'Connect again'}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Loaded>
    </section>
  );
}
