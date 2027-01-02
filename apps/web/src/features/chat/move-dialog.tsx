import type { ProviderProfileView, Session } from '@yoke/contracts';
import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  RadioGroup,
  RadioGroupItem,
  Skeleton,
} from '@yoke/ui';
import { useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useMoveSession, useProviderProfiles } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { useIdempotencyKey } from '../../lib/use-idempotency-key.ts';
import { providerAbout } from '../providers/provider-about.tsx';
import { providerProblem, providerTitle } from '../providers/providers.ts';

interface MoveDialogProps {
  org: string;
  session: Session;
  /** Why the session cannot move now, or null. It can change while the dialog is open. */
  obstacle: string | null;
  onClose: () => void;
  onMoved: (session: Session) => void;
}

/** Chooses where the session goes on, and says what does not go along. */
export function MoveDialog(props: MoveDialogProps) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <Move {...props} />
      </DialogContent>
    </Dialog>
  );
}

function Move({ org, session, obstacle, onClose, onMoved }: MoveDialogProps) {
  const profiles = useProviderProfiles(org);
  const move = useMoveSession(org, session.id);
  const idempotencyKey = useIdempotencyKey();
  const [chosen, setChosen] = useState('');
  const others = profiles.data?.items.filter(
    ({ id, disabled, projectId }) =>
      id !== session.provider?.id && !disabled && (projectId === null || projectId === session.projectId),
  );
  return (
    <form
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen === '' || obstacle !== null) return;
        const input = { providerProfileId: chosen };
        move.mutate(
          { input, idempotencyKey: idempotencyKey(input) },
          {
            onSuccess: (moved) => {
              onMoved(moved);
              onClose();
            },
          },
        );
      }}
    >
      <DialogHeader>
        <DialogTitle>Move to another provider</DialogTitle>
        <DialogDescription>
          {session.provider && `The session is at ${providerTitle(session.provider)} now. `}
          After the move, the next message starts a machine at the new provider.
        </DialogDescription>
      </DialogHeader>
      {others ? (
        <Choices profiles={others} session={session} chosen={chosen} onChoose={setChosen} />
      ) : profiles.isError ? (
        <Alert variant="destructive" title="The providers could not be loaded">
          {errorMessage(profiles.error)}
        </Alert>
      ) : (
        <div role="status" className="grid gap-2">
          <span className="sr-only">Loading the providers</span>
          <Skeleton className="w-1/2" />
          <Skeleton className="w-2/3" />
        </div>
      )}
      <Alert variant="warning" title="Only the conversation moves">
        Files on the current machine are not copied, and the machine is destroyed. Push or export your work
        first. The agent gets the conversation as text; the oldest part of a long one is shortened.
      </Alert>
      {obstacle !== null && <Alert title="Not possible right now">{obstacle}</Alert>}
      {move.isError && (
        <Alert variant="destructive" title="The session was not moved">
          {sentence(errorMessage(move.error))}
        </Alert>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={move.isPending} disabled={chosen === '' || obstacle !== null}>
          Move session
        </Button>
      </DialogFooter>
    </form>
  );
}

function Choices({
  profiles,
  session,
  chosen,
  onChoose,
}: {
  profiles: ProviderProfileView[];
  session: Session;
  chosen: string;
  onChoose: (id: string) => void;
}) {
  if (profiles.length === 0) {
    return (
      <Alert title="There is no other provider">An administrator can connect one in the settings.</Alert>
    );
  }
  return (
    <Field label="New provider">
      <RadioGroup value={chosen} onValueChange={onChoose}>
        {profiles.map((profile) => {
          const problem = providerProblem(profile, session.harness);
          return (
            <RadioGroupItem
              key={profile.id}
              value={profile.id}
              label={providerTitle(profile)}
              disabled={problem !== null}
              description={problem === null ? providerAbout(profile) : sentence(`it ${problem}`)}
            />
          );
        })}
      </RadioGroup>
    </Field>
  );
}
