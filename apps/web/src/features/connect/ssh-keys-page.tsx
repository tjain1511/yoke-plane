import type { SshKey } from '@yoke/contracts';
import {
  Alert,
  Button,
  Field,
  FormSection,
  Input,
  List,
  ListRow,
  PageHeader,
  Panel,
  RelativeTime,
  Section,
  Textarea,
  toast,
} from '@yoke/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
        description="With a key, your own SSH programs and editors reach the machines of your sessions while these run."
      />
      <div className="grid grid-cols-1 gap-8">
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
    <Section
      title="Your keys"
      description="They are yours in every organization. The name to log in with is the ID of a session, the last part of its address in the browser."
    >
      {keys.length === 0 ? (
        <Panel>
          <p className="text-sm text-muted-foreground">
            There is no key yet. “Open in editor” in a session works without one, unless your organization
            allows only keys.
          </p>
        </Panel>
      ) : (
        <List label="Your keys">
          {keys.map((key) => (
            <ListRow
              key={key.id}
              headingAs="h3"
              title={key.name}
              meta={[
                <span key="fingerprint" className="font-mono">
                  {key.fingerprint}
                </span>,
                <>
                  Added <RelativeTime value={key.createdAt} />
                </>,
                key.lastUsedAt === null ? (
                  'Never used'
                ) : (
                  <>
                    Last used <RelativeTime value={key.lastUsedAt} />
                  </>
                ),
              ]}
              actions={
                <Button
                  variant="outline"
                  size="sm"
                  className="text-destructive"
                  aria-label={`Remove ${key.name}`}
                  onClick={() => {
                    setRemoving(key);
                  }}
                >
                  Remove
                </Button>
              }
            />
          ))}
        </List>
      )}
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
    </Section>
  );
}

function AddKey() {
  const { api } = useServices();
  const add = useSshKeyChange((input: { publicKey: string; name?: string }) => api.addSshKey(input));
  const [publicKey, setPublicKey] = useState('');
  const [name, setName] = useState('');
  return (
    <form
      noValidate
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
      <FormSection
        title="Add a key"
        description="Paste the public half: the one line of a file such as ~/.ssh/id_ed25519.pub. The other half never leaves your computer."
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
        <Button type="submit" className="justify-self-end" loading={add.isPending}>
          Add the key
        </Button>
      </FormSection>
    </form>
  );
}
