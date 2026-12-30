import { zodResolver } from '@hookform/resolvers/zod';
import { type ConnectorDetail, type ConnectorView, PutConnectorCredential } from '@yoke/contracts';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  SecretInput,
  toast,
} from '@yoke/ui';
import { type ReactNode, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { errorMessage, invalidFields } from '../../api/api-error.ts';
import { usePutConnectorCredential, useRemoveConnectorCredential } from '../../api/queries.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { Facts } from '../settings/provider-status.tsx';
import { useOrg } from '../shell/org-context.ts';
import { credentialFacts, credentialTitle } from './connector-status.tsx';

const CredentialForm = z.object({
  credential: z
    .string()
    .trim()
    .min(1, 'Paste the credential.')
    .refine(
      (text) => text === '' || PutConnectorCredential.safeParse({ credential: text }).success,
      'A credential is one line of plain characters.',
    ),
});

/** Whether the person may set the credential that their calls use. */
export const canSetCredential = ({ auth, credentialMode, manageable }: ConnectorView): boolean =>
  auth !== 'none' && (credentialMode === 'per_user' || manageable);

const HELP: Record<ConnectorView['auth'], (connector: ConnectorView) => string> = {
  none: () => '',
  oauth: () => '',
  bearer_token: ({ transport, credentialVariable }) =>
    transport === 'http'
      ? 'Sent as a bearer token.'
      : `Given to the command as ${credentialVariable ?? 'a variable'}.`,
  static_header: ({ headerName }) => `Sent in the header ${headerName ?? ''}.`,
};

export interface CredentialFieldsProps {
  connector: ConnectorDetail;
  submitLabel: string;
  onSaved: (connector: ConnectorDetail) => void;
  /** For example a button that closes the dialog. */
  leave: ReactNode;
}

/** The value goes to the API and nowhere else: not into a cache, the address or the storage. */
export function CredentialFields({ connector, submitLabel, onSaved, leave }: CredentialFieldsProps) {
  const { slug } = useOrg();
  const put = usePutConnectorCredential(slug, connector.id);
  const form = useForm({ resolver: zodResolver(CredentialForm), defaultValues: { credential: '' } });
  const problem = form.formState.errors.credential?.message;
  const submit = form.handleSubmit(({ credential }) => {
    // Whatever comes of it, the credential does not stay in the page.
    form.resetField('credential', { defaultValue: '' });
    void put.run(credential, {
      onSuccess: onSaved,
      onError: (error) => {
        const [field] = invalidFields(error);
        if (field) form.setError('credential', { message: field.message });
      },
    });
  });
  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <Field
        label={credentialTitle(connector)}
        required
        error={problem}
        hint={`${HELP[connector.auth](connector)} It is stored encrypted and never shown again.`}
      >
        <SecretInput {...form.register('credential')} />
      </Field>
      {put.error !== null && !problem && (
        <Alert variant="destructive" title="The credential was not stored">
          {errorMessage(put.error)}
        </Alert>
      )}
      <DialogFooter>
        {leave}
        <Button type="submit" loading={put.isPending}>
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

const DESCRIPTIONS: Record<ConnectorView['credentialMode'], string> = {
  per_user: 'Calls of your agents use it, so the other system sees them as yours. Nobody else can use it.',
  shared: 'Calls of every member use it. The other system cannot tell the members apart.',
};

export function CredentialCard({ connector }: { connector: ConnectorDetail }) {
  const [open, setOpen] = useState<'put' | 'remove' | null>(null);
  const { credential, credentialMode, auth, displayName } = connector;
  const canSet = canSetCredential(connector);
  const title = credentialTitle(connector);
  const close = () => {
    setOpen(null);
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{title}</CardTitle>
        <CardDescription>
          {auth === 'none' ? 'This connector takes calls without a sign-in.' : DESCRIPTIONS[credentialMode]}
        </CardDescription>
      </CardHeader>
      {auth !== 'none' && (
        <CardContent className="grid gap-4">
          <Facts label={title} facts={credentialFacts(connector)} />
          {canSet ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant={credential ? 'outline' : 'default'}
                size="sm"
                onClick={() => {
                  setOpen('put');
                }}
              >
                {credential ? 'Replace credential' : 'Add credential'}
              </Button>
              {credential && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  onClick={() => {
                    setOpen('remove');
                  }}
                >
                  Remove credential
                </Button>
              )}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Administrators manage this credential.</p>
          )}
        </CardContent>
      )}
      {open === 'put' && (
        <Dialog
          open
          onOpenChange={(isOpen) => {
            if (!isOpen) close();
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {credential ? 'Replace' : 'Add'} the credential for {displayName}
              </DialogTitle>
              <DialogDescription>
                {credential
                  ? 'The old one is deleted. Running sessions use the new one from their next call on.'
                  : 'Sessions that have this connector can use it from their next call on.'}
              </DialogDescription>
            </DialogHeader>
            <CredentialFields
              connector={connector}
              submitLabel={credential ? 'Replace' : 'Add'}
              leave={
                <Button variant="outline" onClick={close}>
                  Cancel
                </Button>
              }
              onSaved={() => {
                toast({
                  variant: 'success',
                  title: `The credential for ${displayName} was ${credential ? 'replaced' : 'added'}`,
                });
                close();
              }}
            />
          </DialogContent>
        </Dialog>
      )}
      {open === 'remove' && <RemoveCredentialDialog connector={connector} onClose={close} />}
    </Card>
  );
}

function RemoveCredentialDialog({
  connector: { id, displayName, credentialMode },
  onClose,
}: {
  connector: ConnectorDetail;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const remove = useRemoveConnectorCredential(slug, id);
  return (
    <ConfirmDialog
      title={`Remove the credential for ${displayName}?`}
      action="Remove"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(undefined, {
          onSuccess: () => {
            toast({ variant: 'success', title: `The credential for ${displayName} was removed` });
            onClose();
          },
        });
      }}
    >
      {credentialMode === 'shared'
        ? 'It is deleted for good. The next call of every session that uses this connector is refused.'
        : 'It is deleted for good. The next call of your running sessions to this connector is refused.'}
    </ConfirmDialog>
  );
}
