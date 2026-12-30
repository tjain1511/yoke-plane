import {
  type GitAccountView,
  GitHostKind,
  type GitHostView,
  GitRef,
  isAtGitHost,
  SessionRepositoryInput,
  type SessionRepositoryInput as Repository,
} from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import {
  Alert,
  Button,
  cn,
  Field,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Tooltip,
} from '@yoke/ui';
import { Check, ChevronDown, ExternalLink, FolderGit2, GitBranch, Globe, Lock } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { useGitAccounts, useGitBranches, useGitHosts, useGitRepositories } from '../../api/git-queries.ts';
import { gitProblem } from '../../lib/git-connect.ts';
import { useDebounced } from '../../lib/use-debounced.ts';
import { choiceButtonClassName } from '../models/choice-button.tsx';
import { useOrg } from '../shell/org-context.ts';
import { isSameChoice, repositoryName } from './repositories.ts';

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

/**
 * Chooses the repository and branch of a session: a button that says what is chosen and opens the choice.
 * It reads the hosts and the person's git accounts by itself, and shows nothing where git is turned off.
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
  const { slug, access } = useOrg();
  const hosts = useGitHosts(slug, { enabled: access.useGitAccounts });
  const accounts = useGitAccounts(slug, 'me', { enabled: access.useGitAccounts });
  const [open, setOpen] = useState(false);
  const [chosenHost, setChosenHost] = useState<GitHostKind | null>(null);
  const enabled = hosts.data?.items.filter((one) => one.enabled) ?? [];
  const hasAccount = (one: GitHostView) =>
    accounts.data?.items.some((account) => isAtGitHost(account, one.host));
  // Where somebody has an account is where their repositories are.
  const host = enabled.find((one) => one.host === chosenHost) ?? enabled.find(hasAccount) ?? enabled[0];
  // One that is chosen stays, so that it can be taken away where git was turned off since.
  if (!access.useGitAccounts || (hosts.data && !host && value === null)) return null;
  const label = value === null ? (adds ? 'Add repository' : 'No repository') : repositoryName(value);
  const full = value?.ref === undefined ? label : `${label} ${value.ref}`;
  return (
    // Modal, because it can be opened inside a dialog, which would not let it scroll otherwise.
    <Popover modal open={open} onOpenChange={setOpen}>
      <Tooltip side="bottom" content={value === null ? 'The agent works in a clone of it' : full}>
        <PopoverTrigger asChild disabled={disabled}>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Repository: ${full}`}
            {...(invalid && { 'data-invalid': '' })}
            className={cn(choiceButtonClassName(invalid), className)}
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
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent
        align="start"
        aria-label="Repository"
        className="w-96"
        {...(onCloseAutoFocus && { onCloseAutoFocus })}
      >
        {value !== null && accounts.data ? (
          <Chosen value={value} accounts={accounts.data.items} onChange={onChange} />
        ) : host && accounts.data ? (
          <div className="grid grid-cols-1 gap-3">
            {enabled.length > 1 && (
              <Field label="Git host">
                <Select
                  value={host.host}
                  onValueChange={(kind) => {
                    setChosenHost(GitHostKind.parse(kind));
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {enabled.map((one) => (
                      <SelectItem key={one.host} value={one.host}>
                        {one.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
            <Repositories
              key={host.host}
              host={host}
              accounts={accounts.data.items.filter((account) => isAtGitHost(account, host.host))}
              taken={taken}
              onChange={onChange}
            />
          </div>
        ) : hosts.isError || accounts.isError ? (
          <Problem error={hosts.error ?? accounts.error} />
        ) : (
          <Loading what="your git accounts" />
        )}
      </PopoverContent>
    </Popover>
  );
}

const Loading = ({ what }: { what: string }) => (
  <p role="status" className="flex items-center gap-2 text-muted-foreground">
    <Spinner label={null} />
    Loading {what}
  </p>
);

function Problem({ error }: { error: unknown }) {
  const text = gitProblem(error);
  return (
    <Alert variant="destructive" title={text?.title ?? 'This could not be loaded'}>
      {text?.description ?? errorMessage(error)}
    </Alert>
  );
}

interface ChoiceProps {
  accounts: GitAccountView[];
  onChange: (repository: Repository | null) => void;
}
interface Taken {
  taken: readonly Repository[];
}

// ---------------------------------------------------------------- Which repository

/** Whether somebody is pasting an address instead of searching. */
const looksLikeAddress = (text: string, { webUrl }: GitHostView) =>
  /^https?:\/\//i.test(text) || text.toLowerCase().startsWith(`${new URL(webUrl).host}/`);

function Repositories({ host, accounts, taken, onChange }: ChoiceProps & Taken & { host: GitHostView }) {
  const [accountId, setAccountId] = useState('');
  const [text, setText] = useState('');
  const search = text.trim();
  const isAddress = looksLikeAddress(search, host);
  const usable = accounts.filter(({ status }) => status === 'connected');
  const account = usable.find(({ id }) => id === accountId) ?? usable[0];
  const expired = accounts.find(({ status }) => status === 'reconnect_required');
  return (
    <div className="grid grid-cols-1 gap-3">
      {usable.length > 1 && account && (
        <Field label="Git account">
          <Select value={account.id} onValueChange={setAccountId}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {usable.map(({ id, login }) => (
                <SelectItem key={id} value={id}>
                  {login}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
      {(account !== undefined || host.publicUrlsAllowed) && (
        <Field
          label={account ? 'Search' : 'Address of a public repository'}
          hint={
            host.publicUrlsAllowed && account
              ? 'Or paste the https address of any public repository.'
              : undefined
          }
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            placeholder={account ? 'owner/name' : `${host.webUrl}/owner/name`}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </Field>
      )}
      {host.publicUrlsAllowed && (isAddress || (!account && search !== '')) ? (
        <Address host={host} text={search} taken={taken} onChange={onChange} />
      ) : (
        account && <Found account={account} query={search} taken={taken} onChange={onChange} />
      )}
      {!account && <Connect name={host.name} expired={expired !== undefined} />}
      {account?.auth === 'app' && host.installUrl !== null && (
        <p className="text-xs text-muted-foreground">
          Is one missing?{' '}
          <a href={host.installUrl} target="_blank" rel="noreferrer noopener" className={linkClassName}>
            Choose what the App may reach
            <ExternalLink aria-hidden className="ml-1 inline size-3" />
          </a>
        </p>
      )}
    </div>
  );
}
const linkClassName = 'rounded-sm text-foreground underline underline-offset-4';

function Connect({ name, expired }: { name: string; expired: boolean }) {
  const { slug } = useOrg();
  return (
    <div className="grid justify-items-start gap-2 border-t border-border pt-3">
      <p className="text-muted-foreground">
        {expired
          ? `Your ${name} account has to be connected again.`
          : `Connect your ${name} account to choose from your own repositories, private ones too.`}
      </p>
      <Button asChild size="sm" variant="outline">
        <Link to="/o/$orgSlug/settings/git" params={{ orgSlug: slug }}>
          {expired ? `Reconnect ${name}` : `Connect ${name}`}
        </Link>
      </Button>
    </div>
  );
}

function Address({
  host,
  text,
  taken,
  onChange,
}: Taken & {
  host: GitHostView;
  text: string;
  onChange: ChoiceProps['onChange'];
}) {
  const url = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  const parsed = SessionRepositoryInput.safeParse({ host: host.host, url });
  const fits = parsed.success && /^\/[^/]+\/[^/]+/.test(new URL(url).pathname);
  if (!fits) {
    return <p className="text-xs text-muted-foreground">For example {host.webUrl}/owner/name</p>;
  }
  return (
    <Row
      icon={<Globe aria-hidden />}
      title={repositoryName(parsed.data)}
      detail="Cloned without an account. It has to be public."
      taken={taken.some((one) => isSameChoice(one, parsed.data))}
      onSelect={() => {
        onChange(parsed.data);
      }}
    />
  );
}

function Found({
  account,
  query,
  taken,
  onChange,
}: Taken & {
  account: GitAccountView;
  query: string;
  onChange: ChoiceProps['onChange'];
}) {
  const { slug } = useOrg();
  const settled = useDebounced(query);
  const found = useGitRepositories(slug, account.id, settled);
  if (found.isPending) return <Loading what="your repositories" />;
  if (!found.data) return <Problem error={found.error} />;
  const items = found.data.pages.flatMap((page) => page.items);
  return (
    <Results
      label="Repositories"
      empty={settled === '' ? 'This account reaches no repository yet.' : `Nothing found for “${settled}”.`}
      truncated={
        found.data.pages.some(({ truncated }) => truncated) &&
        'There are more than were searched. Type the whole owner/name to find those.'
      }
      query={found}
    >
      {items.map(({ fullName, private: isPrivate, description, defaultBranch }) => (
        <li key={fullName}>
          <Row
            icon={isPrivate ? <Lock aria-label="Private" /> : <Globe aria-label="Public" />}
            title={fullName}
            detail={description ?? defaultBranch}
            taken={taken.some((one) => isSameChoice(one, { host: account.host, fullName }))}
            onSelect={() => {
              onChange({ host: account.host, fullName, accountId: account.id });
            }}
          />
        </li>
      ))}
    </Results>
  );
}

interface More {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  fetchNextPage: () => Promise<unknown>;
}

function Results({
  label,
  empty,
  truncated = false,
  query,
  children,
}: {
  label: string;
  empty: string;
  truncated?: string | false;
  query: More;
  children: ReactNode[];
}) {
  return (
    <div className="grid grid-cols-1 gap-2">
      {children.length === 0 ? (
        <p role="status" className="text-muted-foreground">
          {empty}
        </p>
      ) : (
        <ul aria-label={label} className="-mx-2 max-h-64 overflow-y-auto">
          {children}
          {query.hasNextPage && (
            <li className="p-2">
              <Button
                size="sm"
                variant="outline"
                loading={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                Show more
              </Button>
            </li>
          )}
        </ul>
      )}
      {truncated && !query.hasNextPage && <p className="text-xs text-muted-foreground">{truncated}</p>}
    </div>
  );
}

interface RowProps {
  icon: ReactNode;
  title: string;
  detail?: string | undefined;
  selected?: boolean;
  /** Is there already, so it cannot be chosen again. */
  taken?: boolean;
  onSelect: () => void;
}

const Row = ({ icon, title, detail, selected, taken = false, onSelect }: RowProps) => (
  <button
    type="button"
    aria-pressed={selected}
    disabled={taken}
    onClick={onSelect}
    className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left enabled:hover:bg-accent disabled:opacity-60 [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
  >
    {icon}
    <span className="grid min-w-0 flex-1 gap-0.5">
      <span className="truncate">{title}</span>
      {(taken || detail) && (
        <span className="truncate text-xs text-muted-foreground">{taken ? 'Chosen already' : detail}</span>
      )}
    </span>
    {selected && <Check aria-hidden />}
  </button>
);

// ---------------------------------------------------------------- Which branch

function Chosen({ value, accounts, onChange }: ChoiceProps & { value: Repository }) {
  const name = repositoryName(value);
  const { accountId, fullName } = value;
  // Of another person in a webhook that somebody else made.
  const isOwn = accounts.some(({ id }) => id === accountId);
  const chooseRef = (ref: string | undefined) => {
    const { ref: _before, ...repository } = value;
    onChange({ ...repository, ...(ref !== undefined && { ref }) });
  };
  return (
    <div className="grid grid-cols-1 gap-3">
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 font-medium wrap-anywhere">{name}</p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            onChange(null);
          }}
        >
          Remove
        </Button>
      </div>
      {isOwn && accountId !== undefined && fullName !== undefined ? (
        <Branches accountId={accountId} repository={fullName} chosen={value.ref} onChange={chooseRef} />
      ) : (
        <NamedRef chosen={value.ref} onChange={chooseRef} />
      )}
    </div>
  );
}

interface RefProps {
  chosen: string | undefined;
  onChange: (ref: string | undefined) => void;
}

/** Without an account nobody can be asked for the branches, so it is typed. */
function NamedRef({ chosen, onChange }: RefProps) {
  const [text, setText] = useState(chosen ?? '');
  const ref = text.trim();
  const valid = ref === '' || GitRef.safeParse(ref).success;
  return (
    <Field
      label="Branch, tag or commit"
      hint="Leave it empty for the default branch."
      error={valid ? undefined : 'Git does not accept this name.'}
    >
      <Input
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(event) => {
          const next = event.target.value.trim();
          setText(event.target.value);
          if (next === '') onChange(undefined);
          else if (GitRef.safeParse(next).success) onChange(next);
        }}
      />
    </Field>
  );
}

function Branches({
  accountId,
  repository,
  chosen,
  onChange,
}: RefProps & { accountId: string; repository: string }) {
  const { slug } = useOrg();
  const [text, setText] = useState('');
  const query = useDebounced(text.trim());
  const found = useGitBranches(slug, accountId, repository, query);
  const names = found.data?.pages.flatMap((page) => page.items.map(({ name }) => name)) ?? [];
  const typed = text.trim();
  // A tag or a commit is not among the branches.
  const other = typed !== '' && !names.includes(typed) && GitRef.safeParse(typed).success;
  return (
    <>
      <Field label="Branch, tag or commit">
        <Input
          autoComplete="off"
          spellCheck={false}
          placeholder="Search branches"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
      </Field>
      {typed === '' && (
        <Row
          icon={<GitBranch aria-hidden />}
          title="Default branch"
          selected={chosen === undefined}
          onSelect={() => {
            onChange(undefined);
          }}
        />
      )}
      {found.isPending ? (
        <Loading what="the branches" />
      ) : !found.data ? (
        <Problem error={found.error} />
      ) : (
        <Results
          label="Branches"
          empty={query === '' ? 'There is no branch yet.' : 'No branch starts with this.'}
          query={found}
        >
          {names.map((name) => (
            <li key={name}>
              <Row
                icon={<GitBranch aria-hidden />}
                title={name}
                selected={chosen === name}
                onSelect={() => {
                  onChange(name);
                }}
              />
            </li>
          ))}
        </Results>
      )}
      {other && (
        <Row
          icon={<GitBranch aria-hidden />}
          title={`Use “${typed}”`}
          detail="As a tag, a commit or a branch"
          selected={chosen === typed}
          onSelect={() => {
            onChange(typed);
          }}
        />
      )}
    </>
  );
}
