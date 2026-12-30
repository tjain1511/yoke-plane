import type { SessionRepositoryInput as Repository } from '@yoke/contracts';
import { Button, cn, Tooltip } from '@yoke/ui';
import { ChevronDown, FolderGit2, GitBranch } from 'lucide-react';
import { useState } from 'react';
import { useGitHosts } from '../../api/git-queries.ts';
import { choiceButtonClassName } from '../models/choice-button.tsx';
import { useOrg } from '../shell/org-context.ts';
import { repositoryName } from './repositories.ts';
import { RepositoryDialog } from './repository-dialog.tsx';

export interface RepositoryPickerProps {
  value: Repository | null;
  onChange: (repository: Repository | null) => void;
  /** Offers to add one while there is none, instead of saying that there is none. */
  adds?: boolean;
  /** The session has these already. */
  taken?: readonly Repository[];
  /** Of the button, so that it can look like a field or like a chip. */
  className?: string;
  disabled?: boolean;
  /** The choice was refused. */
  invalid?: boolean;
  onCloseAutoFocus?: (event: Event) => void;
}

/** Whether there is a git host here to choose from. Undefined: not known yet. */
export function useHasGitHost(): boolean | undefined {
  const { slug, access } = useOrg();
  const hosts = useGitHosts(slug, { enabled: access.useGitAccounts });
  if (!access.useGitAccounts) return false;
  return hosts.data?.items.some(({ enabled }) => enabled);
}

/**
 * Chooses the repository and branch of a session: a button that says what is chosen and opens the dialog.
 * It shows nothing where git is turned off.
 */
export function RepositoryPicker({
  value,
  onChange,
  adds = false,
  taken = [],
  className,
  disabled = false,
  invalid = false,
  onCloseAutoFocus,
}: RepositoryPickerProps) {
  const { access } = useOrg();
  const hasHost = useHasGitHost();
  const [open, setOpen] = useState(false);
  // One that is chosen stays, so that it can be taken away where git was turned off since.
  if (!access.useGitAccounts || (hasHost === false && value === null)) return null;
  const label = value === null ? (adds ? 'Add repository' : 'No repository') : repositoryName(value);
  const full = value?.ref === undefined ? label : `${label} ${value.ref}`;
  const finish = (repository: Repository | null) => {
    setOpen(false);
    onChange(repository);
  };
  return (
    <>
      <Tooltip side="bottom" content={value === null ? 'The agent works in a clone of it' : full}>
        <Button
          variant="ghost"
          size="sm"
          aria-haspopup="dialog"
          aria-label={`Repository: ${full}`}
          disabled={disabled}
          {...(invalid && { 'data-invalid': '' })}
          className={cn(choiceButtonClassName(invalid), className)}
          onClick={() => {
            setOpen(true);
          }}
        >
          <FolderGit2 aria-hidden />
          <span className="truncate">{label}</span>
          {value?.ref !== undefined && (
            <>
              {/* The space is not seen; it makes the text match the name. */} <GitBranch aria-hidden />
              <span className="truncate">{value.ref}</span>
            </>
          )}
          {(value !== null || !adds) && <ChevronDown aria-hidden className="@max-sm:hidden" />}
        </Button>
      </Tooltip>
      {open && (
        <RepositoryDialog
          value={value}
          taken={taken}
          action={value === null ? 'Add' : 'Done'}
          onChoose={finish}
          onRemove={
            value === null
              ? undefined
              : () => {
                  finish(null);
                }
          }
          onClose={() => {
            setOpen(false);
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
    </>
  );
}
