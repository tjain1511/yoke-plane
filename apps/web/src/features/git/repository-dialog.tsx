import {
  type GitAccountView,
  type GitHostView,
  GitRef,
  isAtGitHost,
  type ResolvedGitAddress,
  type SessionRepositoryInput as Repository,
} from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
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
  Input,
  LoadingLine,
  LoadingRows,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@yoke/ui';
import { ExternalLink, FolderGit2, GitBranch, Globe, Lock } from 'lucide-react';
import { type SyntheticEvent, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import {
  useGitAccounts,
  useGitBranches,
  useGitHosts,
  useGitRepositories,
  useResolvedGitAddress,
} from '../../api/git-queries.ts';
import { gitProblem } from '../../lib/git-connect.ts';
import { useDebounced } from '../../lib/use-debounced.ts';
import { useOrg } from '../shell/org-context.ts';
import { isSameChoice, repositoryName } from './repositories.ts';
import { SearchList, type SearchOption } from './search-list.tsx';

export interface RepositoryDialogProps {
  /** What is chosen already. Null: nothing. */
  value: Repository | null;
  /** The session has these already. */
  taken?: readonly Repository[];
  /** Of the button that ends it, for example "Add". */
  action: string;
  onChoose: (repository: Repository) => void;
  /** Offers to do without one. */
  onRemove?: (() => void) | undefined;
  /** The choice is being carried out. The dialog stays open until it is closed. */
  isPending?: boolean;
  error?: unknown;
  onClose: () => void;
  onCloseAutoFocus?: ((event: Event) => void) | undefined;
}

/**
 * Chooses a repository and its branch, for a new chat, a running session, a webhook or a skill. Open while it
 * is rendered. Repositories are found by name, or by any address of one.
 */
export function RepositoryDialog(props: RepositoryDialogProps) {
  const { value, taken = [], action, onChoose, onRemove, isPending = false, error = null, onClose } = props;
  const { slug } = useOrg();
  const [picked, setPicked] = useState(value);
  const [validRef, setValidRef] = useState(true);
  const hosts = useGitHosts(slug);
  const accounts = useGitAccounts(slug, 'me');
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    // A dialog inside a form is not a part of it.
    event.stopPropagation();
    if (picked && validRef && !isPending) onChoose(picked);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent {...(props.onCloseAutoFocus && { onCloseAutoFocus: props.onCloseAutoFocus })}>
        <DialogHeader>
          <DialogTitle>{value === null ? 'Add a repository' : 'Repository'}</DialogTitle>
          <DialogDescription>
            {picked === null
              ? 'Search your repositories, or paste the address of any.'
              : 'It is cloned at the default branch unless you choose something else.'}
          </DialogDescription>
        </DialogHeader>
        <form noValidate className="grid grid-cols-1 gap-5" onSubmit={submit}>
          {!hosts.data || !accounts.data ? (
            hosts.isError || accounts.isError ? (
              <Problem error={hosts.error ?? accounts.error} />
            ) : (
              <LoadingRows label="Loading your git accounts" rows={5} icon />
            )
          ) : picked === null ? (
            <Search
              hosts={hosts.data.items.filter(({ enabled }) => enabled)}
              accounts={accounts.data.items}
              taken={taken}
              onPick={setPicked}
            />
          ) : (
            <Picked
              value={picked}
              accounts={accounts.data.items}
              onChange={setPicked}
              onValid={setValidRef}
              onOther={() => {
                setPicked(null);
              }}
            />
          )}
          {error !== null && <Problem error={error} />}
          {/* Until something is picked there is nothing to end with, and choosing goes on by itself. */}
          <DialogFooter>
            {onRemove && (
              <Button variant="ghost" className="sm:mr-auto" onClick={onRemove}>
                Remove
              </Button>
            )}
            <Button variant="outline" onClick={onClose}>
              Cancel
            </Button>
            {picked !== null && (
              <Button type="submit" disabled={!validRef} loading={isPending}>
                {action}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Problem({ error }: { error: unknown }) {
  const text = gitProblem(error);
  return (
    <Alert variant="destructive" title={text?.title ?? 'That did not work'}>
      {text?.description ?? errorMessage(error)}
    </Alert>
  );
}

// ---------------------------------------------------------------- Which repository

const linkClassName = 'rounded-sm text-foreground underline underline-offset-4';

/** Whether somebody is pasting an address instead of searching. */
const isAddress = (text: string, hosts: readonly GitHostView[]) =>
  /^(?:https?:\/\/|ssh:\/\/|git@)/i.test(text) ||
  hosts.some(({ webUrl }) => text.toLowerCase().startsWith(`${new URL(webUrl).host}/`));
const isFullName = (text: string) => /^[^\s/]+\/[^\s]+[^\s/]$/.test(text);

interface SearchProps {
  hosts: GitHostView[];
  accounts: GitAccountView[];
  taken: readonly Repository[];
  onPick: (repository: Repository) => void;
}

function Search({ hosts, accounts, taken, onPick }: SearchProps) {
  const { slug } = useOrg();
  const [text, setText] = useState('');
  const [accountId, setAccountId] = useState('');
  const hostOf = ({ host }: GitAccountView) => hosts.find((one) => isAtGitHost({ host }, one.host));
  const usable = accounts.filter((account) => account.status === 'connected' && hostOf(account));
  const account = usable.find(({ id }) => id === accountId) ?? usable[0];
  const query = useDebounced(text.trim());
  const address = isAddress(query, hosts);
  const found = useGitRepositories(slug, account?.id ?? '', query, {
    enabled: account !== undefined && !address,
  });
  const items = found.data?.pages.flatMap((page) => page.items) ?? [];
  const isSettled = !found.isPending && !found.isPlaceholderData;
  // The whole name of one that the list does not have may still be a public one.
  const named = isFullName(query) && (!account || (isSettled && items.length === 0));
  const resolves = address || named;
  const resolved = useResolvedGitAddress(
    slug,
    { address: query, ...(account && { host: account.host, accountId: account.id }) },
    { enabled: resolves },
  );
  const canAddress = hosts.some(({ publicUrlsAllowed }) => publicUrlsAllowed);
  const isTaken = (one: Pick<Repository, 'host' | 'fullName'>) =>
    taken.some((held) => isSameChoice(held, one));

  const optionOf = (
    host: Repository['host'],
    { fullName, private: isPrivate, description }: (typeof items)[number],
    detail?: string,
  ): SearchOption => {
    const [name = '', ...owner] = fullName.split('/').reverse();
    const there = isTaken({ host, fullName });
    return {
      value: fullName,
      name: fullName,
      title: (
        <>
          <span className="text-muted-foreground">{`${owner.reverse().join('/')}/`}</span>
          {name}
        </>
      ),
      detail: there ? 'Is there already' : (detail ?? description ?? undefined),
      icon: isPrivate ? <Lock aria-hidden /> : <Globe aria-hidden />,
      disabled: there,
    };
  };
  const options = resolves
    ? resolved.data
      ? [optionOf(resolved.data.host, resolved.data.repository, resolvedDetail(resolved.data))]
      : []
    : account
      ? items.map((item) => optionOf(account.host, item))
      : [];
  const pick = (fullName: string) => {
    if (resolves) {
      if (resolved.data) onPick(inputOf(resolved.data, hosts));
    } else if (account) onPick({ host: account.host, fullName, accountId: account.id });
  };
  const waits = text.trim() !== query || (resolves ? resolved.isPending : account && found.isPending);
  const failure = resolves ? resolved.error : found.error;
  const instead = waits ? (
    resolves || (!account && query !== '') ? (
      <LoadingLine>Looking for it</LoadingLine>
    ) : (
      <LoadingRows label="Loading your repositories" rows={5} icon />
    )
  ) : failure && options.length === 0 ? (
    <Problem error={failure} />
  ) : options.length > 0 ? undefined : account ? (
    <p role="status" className="text-muted-foreground">
      {query === '' ? 'This account reaches no repository yet.' : `Nothing found for “${query}”.`}
    </p>
  ) : (
    <Connect hosts={hosts} accounts={accounts} canAddress={canAddress} />
  );
  const truncated = !resolves && !found.hasNextPage && found.data?.pages.some((page) => page.truncated);
  const installUrl = account?.auth === 'app' ? (hostOf(account)?.installUrl ?? null) : null;
  return (
    <div className="grid grid-cols-1 gap-2">
      <SearchList
        label="Search repositories"
        placeholder={account ? 'Name, or an address' : 'https://github.com/owner/name'}
        listLabel="Repositories"
        text={text}
        onText={setText}
        options={options}
        onSelect={pick}
        instead={instead}
        more={
          !resolves && found.hasNextPage
            ? { load: () => void found.fetchNextPage(), isLoading: found.isFetchingNextPage }
            : undefined
        }
        beside={
          usable.length > 1 &&
          account && (
            <Select value={account.id} onValueChange={setAccountId}>
              <SelectTrigger
                aria-label="Git account"
                className="max-w-44 max-sm:max-w-full max-sm:basis-full"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {usable.map((one) => (
                  <SelectItem key={one.id} value={one.id}>
                    {`${one.login} (${hostOf(one)?.name ?? one.host})`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        }
      />
      <p className="text-xs text-muted-foreground empty:hidden">
        {truncated && 'There are more than were searched. Type the whole owner/name to find those. '}
        {installUrl !== null && (
          <>
            Is one missing?{' '}
            <a href={installUrl} target="_blank" rel="noreferrer noopener" className={linkClassName}>
              Choose what the App may reach
              <ExternalLink aria-hidden className="ml-1 inline size-3" />
            </a>
          </>
        )}
        {account?.auth === 'token' && (
          <>
            Is one missing? The token may not reach it.{' '}
            <Link to="/o/$orgSlug/settings/git" params={{ orgSlug: slug }} className={linkClassName}>
              Git accounts
            </Link>
          </>
        )}
      </p>
    </div>
  );
}

const resolvedDetail = ({ accountId, ref }: ResolvedGitAddress) =>
  [
    accountId === null ? 'Public, cloned without an account' : 'Cloned with your account',
    ...(ref === null ? [] : [`at ${ref}`]),
  ].join(', ');

/** What a session is started with. Without an account that is the address. */
function inputOf({ host, repository, accountId, ref }: ResolvedGitAddress, hosts: GitHostView[]): Repository {
  const { fullName } = repository;
  const web = hosts.find((one) => isAtGitHost({ host }, one.host))?.webUrl ?? '';
  return {
    host,
    ...(accountId === null ? { url: `${web}/${fullName}` } : { fullName, accountId }),
    ...(ref !== null && GitRef.safeParse(ref).success && { ref }),
  };
}

function Connect({
  hosts,
  accounts,
  canAddress,
}: Pick<SearchProps, 'hosts' | 'accounts'> & { canAddress: boolean }) {
  const { slug } = useOrg();
  const names = hosts.map(({ name }) => name).join(' or ');
  const expired = accounts.length > 0;
  return (
    <div className="grid justify-items-center gap-3 px-4 py-8 text-center">
      <FolderGit2 aria-hidden className="size-6 text-muted-foreground" />
      <p className="max-w-sm text-muted-foreground">
        {expired
          ? `Your ${names} account has to be connected again.`
          : `Connect your ${names} account to choose from your own repositories, private ones too.`}
        {canAddress && ' A public repository only needs its address.'}
      </p>
      <Button asChild size="sm" variant="outline">
        <Link to="/o/$orgSlug/settings/git" params={{ orgSlug: slug }}>
          {`${expired ? 'Reconnect' : 'Connect'} ${names}`}
        </Link>
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- Which branch

interface PickedProps {
  value: Repository;
  accounts: GitAccountView[];
  onChange: (repository: Repository) => void;
  onValid: (valid: boolean) => void;
  onOther: () => void;
}

function Picked({ value, accounts, onChange, onValid, onOther }: PickedProps) {
  const { accountId, fullName } = value;
  // Of another person in a webhook that somebody else made.
  const isOwn = accounts.some(({ id }) => id === accountId);
  const chooseRef = (ref: string | undefined) => {
    const { ref: _before, ...repository } = value;
    onChange({ ...repository, ...(ref !== undefined && { ref }) });
  };
  return (
    <div className="grid grid-cols-1 gap-3">
      <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/50 py-2 pr-2 pl-3">
        <FolderGit2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <p className="min-w-0 flex-1 text-sm font-medium wrap-anywhere">{repositoryName(value)}</p>
        <Button size="sm" variant="ghost" onClick={onOther}>
          Choose another
        </Button>
      </div>
      {isOwn && accountId !== undefined && fullName !== undefined ? (
        <Branches accountId={accountId} repository={fullName} chosen={value.ref} onChange={chooseRef} />
      ) : (
        <NamedRef chosen={value.ref} onChange={chooseRef} onValid={onValid} />
      )}
    </div>
  );
}

interface RefProps {
  chosen: string | undefined;
  onChange: (ref: string | undefined) => void;
}

/** Without an account nobody can be asked for the branches, so it is typed. */
function NamedRef({ chosen, onChange, onValid }: RefProps & Pick<PickedProps, 'onValid'>) {
  const [text, setText] = useState(chosen ?? '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);
  const ref = text.trim();
  const valid = ref === '' || GitRef.safeParse(ref).success;
  return (
    <Field
      label="Branch, tag or commit"
      hint="Leave it empty for the default branch."
      error={valid ? undefined : 'Git does not accept this name.'}
    >
      <Input
        ref={input}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={text}
        onChange={(event) => {
          const next = event.target.value.trim();
          const fits = next === '' || GitRef.safeParse(next).success;
          setText(event.target.value);
          onValid(fits);
          if (fits) onChange(next === '' ? undefined : next);
        }}
      />
    </Field>
  );
}

/** Stands for the default branch. No branch can have this name. */
const DEFAULT = ' ';

function Branches({
  accountId,
  repository,
  chosen,
  onChange,
}: RefProps & { accountId: string; repository: string }) {
  const { slug } = useOrg();
  const [text, setText] = useState('');
  const typed = text.trim();
  const query = useDebounced(typed);
  const found = useGitBranches(slug, accountId, repository, query);
  const names = found.data?.pages.flatMap((page) => page.items.map(({ name }) => name)) ?? [];
  const icon = <GitBranch aria-hidden />;
  const option = (name: string, detail?: string): SearchOption => ({
    ...{ value: name, name, title: name, detail, icon },
  });
  const isListed = chosen === undefined || names.includes(chosen);
  const options = [
    ...(typed === '' ? [{ ...option('Default branch'), value: DEFAULT }] : []),
    ...(typed === '' && !isListed && !found.isPending ? [option(chosen, 'Chosen')] : []),
    ...names.map((name) => option(name)),
    // A tag or a commit is not among the branches.
    ...(typed !== '' && !names.includes(typed) && GitRef.safeParse(typed).success
      ? [{ ...option(typed, 'Use it as a tag, a commit or a branch') }]
      : []),
  ];
  return (
    <SearchList
      label="Search branches"
      placeholder="Branch, tag or commit"
      listLabel="Branches"
      text={text}
      onText={setText}
      options={options}
      selected={chosen ?? DEFAULT}
      onSelect={(value) => {
        onChange(value === DEFAULT ? undefined : value);
      }}
      instead={
        found.isPending ? (
          <LoadingRows label="Loading the branches" rows={4} icon />
        ) : !found.data ? (
          <Problem error={found.error} />
        ) : options.length === 0 ? (
          <p role="status" className="text-muted-foreground">
            No branch starts with this.
          </p>
        ) : undefined
      }
      more={
        found.hasNextPage
          ? { load: () => void found.fetchNextPage(), isLoading: found.isFetchingNextPage }
          : undefined
      }
    />
  );
}
