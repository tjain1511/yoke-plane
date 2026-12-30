import type { SecretBindingView } from '@yoke/contracts';
import { Badge, Button, toast } from '@yoke/ui';
import { useState } from 'react';
import { useProjects } from '../../api/queries.ts';
import { useRemoveSecretBinding } from '../../api/secrets-queries.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { useOrg } from '../shell/org-context.ts';
import { bindingProblem, deliveryText, SOURCE_NAMES, variablesOf } from './secrets.ts';

/** The names of variables, which are safe to show to everybody who may start a session. */
export function Delivered({ delivery }: Pick<SecretBindingView, 'delivery'>) {
  const variables = variablesOf(delivery);
  if (variables === null) return <span className="font-medium">{deliveryText(delivery)}</span>;
  return (
    <span className="flex flex-wrap gap-1.5">
      {variables.map((name) => (
        <code
          key={name}
          className="rounded-sm border border-border bg-muted px-1.5 py-0.5 font-mono text-xs wrap-anywhere"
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
      <ul aria-label={label} className="divide-y divide-border">
        {bindings.map((binding) => {
          const { id, source, projectId, mode, delivery } = binding;
          const problem = bindingProblem(binding);
          const personal = source.scope === 'personal';
          return (
            <li key={id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
              <div className="grid min-w-0 flex-1 basis-64 gap-1.5">
                <Delivered delivery={delivery} />
                <span className="text-xs text-muted-foreground wrap-anywhere">
                  {showSource && `From ${source.name} (${SOURCE_NAMES[source.kind]}). `}
                  {nameOf(projectId)}: {sessionsOf(mode, personal)}.
                </span>
              </div>
              <span className="flex flex-wrap items-center gap-2">
                {problem !== null && <Badge variant="warning">Source disabled</Badge>}
                {personal && <Badge variant="secondary">Only yours</Badge>}
                <Badge variant="outline">{mode === 'always' ? 'Always' : 'Optional'}</Badge>
                {(personal || access.manageSecrets) && (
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
                )}
              </span>
            </li>
          );
        })}
      </ul>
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
      Sessions no longer get it from their next turn on. The source stays.
    </ConfirmDialog>
  );
}
