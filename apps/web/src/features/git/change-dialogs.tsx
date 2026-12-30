import {
  CommitMessage,
  PullRequestText,
  type RepositoryChanges,
  type RepositoryOutcome,
  RepositoryProblem,
  type SessionRepositoryView,
} from '@yoke/contracts';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Textarea,
  toast,
} from '@yoke/ui';
import { type ReactNode, useId, useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import { useOpenPullRequest, useRepositoryAction } from '../../api/git-queries.ts';
import type { RepositoryPlace } from '../../api/git.ts';
import { sentence } from '../../lib/format.ts';
import { gitProblem } from '../../lib/git-connect.ts';
import { useIdempotencyKey } from '../../lib/use-idempotency-key.ts';
import { counted, WORK_PROBLEMS } from './repositories.ts';

/** Why something did not happen: the machine refused, the API did, or nobody answered. */
export function OutcomeAlert({
  title,
  outcome,
  error,
}: {
  title: string;
  outcome?: RepositoryOutcome | undefined;
  error: Error | null;
}) {
  if (error) {
    const problem = gitProblem(error);
    const state = hasCode(error, 'repository_not_ready')
      ? RepositoryProblem.safeParse(error.details['problem'])
      : undefined;
    return (
      <Alert variant="destructive" title={problem?.title ?? title}>
        {problem?.description ??
          // The API says it better for a pull request, because it names the branch.
          (state?.success && state.data === 'no_work_branch' ? WORK_PROBLEMS.no_work_branch : null) ??
          sentence(errorMessage(error))}
      </Alert>
    );
  }
  if (!outcome || outcome.ok) return null;
  const { problem } = outcome;
  // What a hook or git printed is what the person needs.
  const says = problem === 'hook_refused' || WORK_PROBLEMS[problem] === null ? outcome.error : null;
  return (
    <Alert variant="destructive" title={title}>
      {WORK_PROBLEMS[problem]}
      {says !== null && (
        <span className="mt-1 block max-h-40 overflow-y-auto font-mono text-xs whitespace-pre-wrap wrap-anywhere">
          {says}
        </span>
      )}
    </Alert>
  );
}

interface FormDialogProps {
  title: string;
  description: ReactNode;
  action: string;
  isPending: boolean;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}

function FormDialog({ title, description, action, isPending, onSubmit, onClose, children }: FormDialogProps) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <form
          noValidate
          className="grid grid-cols-1 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!isPending) onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {children}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={isPending}>
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface ChangeDialogProps {
  org: string;
  place: RepositoryPlace;
  view: SessionRepositoryView;
  onClose: () => void;
}

export function CommitDialog({
  org,
  place,
  view,
  changes,
  onClose,
}: ChangeDialogProps & { changes: RepositoryChanges }) {
  const action = useRepositoryAction(org, place);
  const idempotencyKey = useIdempotencyKey();
  const [message, setMessage] = useState(view.suggestion.commitMessage);
  const [invalid, setInvalid] = useState(false);
  const { uncommitted } = changes.counts;
  return (
    <FormDialog
      title="Commit all changes"
      description={`${counted(uncommitted, 'changed file')}, new ones included, on ${changes.branch ?? 'the branch'}. Nothing leaves the machine until you push.`}
      action="Commit"
      isPending={action.isPending}
      onClose={onClose}
      onSubmit={() => {
        const parsed = CommitMessage.safeParse(message);
        setInvalid(!parsed.success);
        if (!parsed.success) return;
        const input = { kind: 'commit', message: parsed.data } as const;
        action.mutate(
          // After a refusal it is another request: the answer to the last one would come again.
          { action: input, idempotencyKey: idempotencyKey([input, action.submittedAt, action.data?.ok]) },
          {
            onSuccess: (outcome) => {
              if (!outcome.ok) return;
              toast({ variant: 'success', title: 'Committed' });
              onClose();
            },
          },
        );
      }}
    >
      <Field
        label="Message"
        hint="The first line is the title."
        error={invalid ? 'Enter a message of up to 5,000 characters.' : undefined}
      >
        <Textarea
          rows={4}
          value={message}
          onChange={(event) => {
            setMessage(event.target.value);
          }}
        />
      </Field>
      <OutcomeAlert title="Nothing was committed" outcome={action.data} error={action.error} />
    </FormDialog>
  );
}

export function PullRequestDialog({ org, place, view, onClose }: ChangeDialogProps) {
  const { pullRequestName: name, suggestion, repository } = view;
  const open = useOpenPullRequest(org, place);
  const [text, setText] = useState(suggestion.pullRequest);
  const [invalid, setInvalid] = useState<string[]>([]);
  const draftId = useId();
  return (
    <FormDialog
      title={`Open a ${name}`}
      description={`From ${repository.branch ?? 'the branch'} into ${repository.baseBranch ?? 'the base branch'} of ${repository.fullName}, with your git account.`}
      action={`Open ${name}`}
      isPending={open.isPending}
      onClose={onClose}
      onSubmit={() => {
        const parsed = PullRequestText.safeParse(text);
        setInvalid(parsed.success ? [] : parsed.error.issues.map(({ path }) => String(path[0])));
        if (!parsed.success) return;
        open.mutate(parsed.data, {
          onSuccess: ({ repository: { pullRequest } }) => {
            toast({
              variant: 'success',
              title: `${sentence(name).slice(0, -1)} #${String(pullRequest?.number ?? '')} is open`,
            });
            onClose();
          },
        });
      }}
    >
      <Field
        label="Title"
        required
        error={invalid.includes('title') ? 'Enter a title of up to 250 characters.' : undefined}
      >
        <Input
          autoComplete="off"
          value={text.title}
          onChange={(event) => {
            setText({ ...text, title: event.target.value });
          }}
        />
      </Field>
      <Field
        label="Description"
        hint="Markdown. Everybody who can read the repository sees it."
        error={invalid.includes('body') ? 'It is too long.' : undefined}
      >
        <Textarea
          rows={6}
          value={text.body}
          onChange={(event) => {
            setText({ ...text, body: event.target.value });
          }}
        />
      </Field>
      <div className="flex items-center gap-2 text-sm">
        <Checkbox
          id={draftId}
          checked={text.draft}
          onCheckedChange={(checked) => {
            setText({ ...text, draft: checked === true });
          }}
        />
        <label htmlFor={draftId}>Draft, not ready for a review yet</label>
      </div>
      <OutcomeAlert title={`No ${name} was opened`} error={open.error} />
    </FormDialog>
  );
}
