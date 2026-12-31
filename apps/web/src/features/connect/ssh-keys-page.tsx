import type { SshKey } from '@yoke/contracts';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  IconButton,
  Input,
  PageHeader,
  RelativeTime,
  Textarea,
  toast,
} from '@yoke/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { queryKeys } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useServices } from '../../services.tsx';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';

export function SshKeysPage() {
  useDocumentTitle('SSH keys');
  const { access } = useOrg();
  const { api } = useServices();
  const keys = useQuery({
    queryKey: queryKeys.sshKeys(),
    queryFn: ({ signal }) => api.sshKeys(signal),
    enabled: access.openAccess,
  });
  if (!access.openAccess) return <NoPermission need="the member role to use SSH" />;
  return (
    <>
      <PageHeader
        title="SSH keys"
        description="With a key, your own SSH programs and editors reach the machines of your sessions whenever these run. Open in editor in a session works without one, unless your organization allows only keys."
      />
      <div className="grid grid-cols-1 gap-6">
        <Loaded query={keys} failure="Your SSH keys could not be loaded">
          {({ items }) => <Keys keys={items} />}
        </Loaded>
        <AddKey />
      </div>
    </>
  );
}

function useSshKeyChange<T>(change: (input: T) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: change,
    onSuccess: () => {
      // A session says whether the person has a key.
      void queryClient.invalidateQueries({ predicate: ({ queryKey }) => queryKey[2] === 'access' });
      return queryClient.invalidateQueries({ queryKey: queryKeys.sshKeys() });
    },
  });
}

function Keys({ keys }: { keys: readonly SshKey[] }) {
  const { api } = useServices();
  const remove = useSshKeyChange((id: string) => api.removeSshKey(id));
  const [removing, setRemoving] = useState<SshKey | null>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Your keys</CardTitle>
        <CardDescription>
          They are yours in every organization. The name to log in with is the ID of a session, the last part
          of its address in the browser.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {keys.length === 0 ? (
          <p className="text-sm text-muted-foreground">There is no key yet.</p>
        ) : (
          <ul className="grid grid-cols-1 divide-y divide-border">
            {keys.map((key) => (
              <li key={key.id} className="flex min-w-0 items-start gap-3 py-3 text-sm first:pt-0 last:pb-0">
                <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <span className="font-medium wrap-anywhere">{key.name}</span>
                  <span className="font-mono text-xs text-muted-foreground wrap-anywhere">
                    {key.fingerprint}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Added <RelativeTime value={key.createdAt} />.{' '}
                    {key.lastUsedAt === null ? (
                      'Never used.'
                    ) : (
                      <>
                        Last used <RelativeTime value={key.lastUsedAt} />.
                      </>
                    )}
                  </span>
                </div>
                <IconButton
                  label={`Remove ${key.name}`}
                  onClick={() => {
                    setRemoving(key);
                  }}
                >
                  <Trash2 aria-hidden />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          action="Remove the key"
          destructive
          isPending={remove.isPending}
          error={remove.error}
          onConfirm={() => {
            remove.mutate(removing.id, {
              onSuccess: () => {
                setRemoving(null);
              },
            });
          }}
          onClose={() => {
            remove.reset();
            setRemoving(null);
          }}
        >
          Whoever is logged in with it now is cut off at once.
        </ConfirmDialog>
      )}
    </Card>
  );
}

function AddKey() {
  const { api } = useServices();
  const add = useSshKeyChange((input: { publicKey: string; name?: string }) => api.addSshKey(input));
  const [publicKey, setPublicKey] = useState('');
  const [name, setName] = useState('');
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Add a key</CardTitle>
        <CardDescription>
          Paste the public half: the one line of a file such as ~/.ssh/id_ed25519.pub. The other half never
          leaves your computer.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          className="grid grid-cols-1 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (publicKey.trim() === '' || add.isPending) return;
            const input = { publicKey: publicKey.trim(), ...(name.trim() !== '' && { name: name.trim() }) };
            add.mutate(input, {
              onSuccess: () => {
                setPublicKey('');
                setName('');
                toast({ title: 'The key was added' });
              },
            });
          }}
        >
          <Field label="Public key" required>
            <Textarea
              rows={3}
              spellCheck={false}
              autoComplete="off"
              placeholder="ssh-ed25519 AAAA… laptop"
              className="font-mono text-xs"
              value={publicKey}
              onChange={(event) => {
                setPublicKey(event.target.value);
              }}
            />
          </Field>
          <Field label="Name (optional)">
            <Input
              autoComplete="off"
              maxLength={80}
              placeholder="As in the key"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </Field>
          {add.isError && (
            <Alert variant="destructive" title="The key was not added">
              {sentence(errorMessage(add.error))}
            </Alert>
          )}
          <Button type="submit" className="justify-self-start" loading={add.isPending}>
            Add the key
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
