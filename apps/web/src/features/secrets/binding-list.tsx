import type { SecretBindingView } from '@yoke/contracts';
import { Badge, Button, List, ListRow, toast } from '@yoke/ui';
import { useState } from 'react';
import { useProjects } from '../../api/queries.ts';
import { useRemoveSecretBinding } from '../../api/secrets-queries.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { useOrg } from '../shell/org-context.ts';
import { deliveryText, SOURCE_NAMES, variablesOf } from './secrets.ts';

/** The names of variables, which are safe to show to everybody who may start a session. */
export function Delivered({ delivery }: Pick<SecretBindingView, 'delivery'>) {
  const variables = variablesOf(delivery);
  if (variables === null) return <span className="font-medium">{deliveryText(delivery)}</span>;
  return <Variables names={variables} />;
}

export function Variables({ names }: { names: readonly string[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {names.map((name) => (
        <code
          key={name}
          className="rounded-sm border border-border bg-muted px-1.5 py-0.5 font-mono text-xs font-normal wrap-anywhere"
        >
          {name}
        </code>
      ))}
    </span>
  );
}

function sessionsOf(mode: SecretBindingView['mode'], personal: boolean): string {
  if (mode === 'always') return personal ? 'all your sessions' : 'all sessions';
  return personal ? 'those of your sessions that choose it' : 'sessions that choose it';
}

/** Which sessions get what. Whoever may take it away can do it here. */
export function BindingList({
  label,
  bindings,
  showSource = true,
}: {
  label: string;
  bindings: SecretBindingView[];
  showSource?: boolean;
}) {
  const { slug, access } = useOrg();
  const projects = useProjects(slug);
  const [removing, setRemoving] = useState<SecretBindingView | null>(null);
  const nameOf = (projectId: string | null) =>
    projectId === null
      ? 'Every project'
      : (projects.data?.items.find(({ id }) => id === projectId)?.name ??
        (projects.data ? 'A removed project' : '…'));
  return (
    <>
      <List label={label}>
        {bindings.map((binding) => {
          const { id, source, projectId, mode, delivery } = binding;
          const personal = source.scope === 'personal';
          return (
            <ListRow
              key={id}
              headingAs="p"
              title={<Delivered delivery={delivery} />}
              status={
                <>
                  <Badge variant="outline">{mode === 'always' ? 'Always' : 'Optional'}</Badge>
                  {personal && <Badge variant="outline">Only yours</Badge>}
                  {source.problem && (
                    <Badge variant="warning">
                      {source.status === 'disabled' ? 'Source disabled' : 'Does not work'}
                    </Badge>
                  )}
                </>
              }
              meta={[
                showSource && `From ${source.name} (${SOURCE_NAMES[source.kind]})`,
                `${nameOf(projectId)}: ${sessionsOf(mode, personal)}`,
              ]}
              actions={
                (personal || access.manageSecrets) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    aria-label={`Remove ${deliveryText(delivery)} from ${source.name}`}
                    onClick={() => {
                      setRemoving(binding);
                    }}
                  >
                    Remove
                  </Button>
                )
              }
            />
          );
        })}
      </List>
      {removing && (
        <RemoveDialog
          binding={removing}
          onClose={() => {
            setRemoving(null);
          }}
        />
      )}
    </>
  );
}

function RemoveDialog({ binding, onClose }: { binding: SecretBindingView; onClose: () => void }) {
  const { slug } = useOrg();
  const remove = useRemoveSecretBinding(slug);
  const what = deliveryText(binding.delivery);
  return (
    <ConfirmDialog
      title={`Stop giving ${what} to sessions?`}
      action="Remove"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(binding.id, {
          onSuccess: () => {
            toast({ variant: 'success', title: 'Sessions do not get it any more', description: what });
            onClose();
          },
        });
      }}
    >
      Sessions that run lose it too. A program that has already read it keeps it until it ends. The source
      stays.
    </ConfirmDialog>
  );
}
