import { type AccountPoolView, CreateAccountPool, type HarnessKind } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import {
  Alert,
  Badge,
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
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from '@yoke/ui';
import { useId, useState } from 'react';
import { errorMessage, hasCode, invalidFields } from '../../api/api-error.ts';
import { useCreateAccountPool, useUpdateAccountPool } from '../../api/automation-queries.ts';
import { useHarnessAccounts, useHarnesses } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { useIdempotencyKey } from '../../lib/use-idempotency-key.ts';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';

const LIMIT = CreateAccountPool.shape.maxSessionsPerAccount.unwrap();
const USUAL_LIMIT = CreateAccountPool.shape.maxSessionsPerAccount.parse(undefined);

interface Candidate {
  id: string;
  label: string;
  removed: boolean;
}

/** Creates a pool, or changes the one it is given. Its harness stays. */
export function AccountPoolDialog({ pool, onClose }: { pool?: AccountPoolView; onClose: () => void }) {
  const { slug } = useOrg();
  const harnesses = useHarnesses(slug);
  const accounts = useHarnessAccounts(slug);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{pool ? `Edit ${pool.name}` : 'Create an account pool'}</DialogTitle>
          <DialogDescription>
            Only shared accounts with an API key can be in a pool. A stored subscription belongs to one
            person.
          </DialogDescription>
        </DialogHeader>
        <Loaded query={harnesses} failure="The harnesses could not be loaded" headingAs="h3">
          {({ items }) => (
            <Loaded query={accounts} failure="The harness accounts could not be loaded" headingAs="h3">
              {({ items: all }) => {
                const kinds = items.flatMap(({ kind, requiresAccount }) => (requiresAccount ? [kind] : []));
                const shared = all.filter(
                  ({ scope, mode, status }) =>
                    scope === 'organization' && mode === 'api_key' && status === 'active',
                );
                return (
                  <PoolForm
                    pool={pool}
                    kinds={kinds}
                    // The harness that there is something to choose for.
                    first={pool?.harness ?? shared[0]?.harness ?? kinds[0]}
                    candidates={(harness) => {
                      const usable = shared.filter((account) => account.harness === harness);
                      const gone = (pool?.accounts ?? []).filter(
                        ({ id }) => !usable.some((account) => account.id === id),
                      );
                      return [
                        ...usable.map(({ id, label }) => ({ id, label, removed: false })),
                        ...gone.map(({ id, label, status }) => ({
                          id,
                          label,
                          removed: status === 'revoked',
                        })),
                      ];
                    }}
                    onClose={onClose}
                  />
                );
              }}
            </Loaded>
          )}
        </Loaded>
      </DialogContent>
    </Dialog>
  );
}

interface PoolFormProps {
  pool: AccountPoolView | undefined;
  kinds: HarnessKind[];
  first: HarnessKind | undefined;
  candidates: (harness: HarnessKind) => Candidate[];
  onClose: () => void;
}

type Problems = Partial<Record<'name' | 'maxSessionsPerAccount' | 'accountIds', string>>;

function PoolForm({ pool, kinds, first, candidates, onClose }: PoolFormProps) {
  const { slug } = useOrg();
  const id = useId();
  const create = useCreateAccountPool(slug);
  const update = useUpdateAccountPool(slug, pool?.id ?? '');
  const idempotencyKey = useIdempotencyKey();
  const [name, setName] = useState(pool?.name ?? '');
  const [harness, setHarness] = useState(first);
  const [limit, setLimit] = useState(String(pool?.maxSessionsPerAccount ?? USUAL_LIMIT));
  const [accountIds, setAccountIds] = useState(pool?.accounts.map((account) => account.id) ?? []);
  const [problems, setProblems] = useState<Problems>({});
  const command = pool ? update : create;

  if (harness === undefined) {
    return (
      <Alert title="No harness here needs an account">
        Whoever runs this installation decides which harnesses are enabled.
      </Alert>
    );
  }
  const accounts = candidates(harness);

  const submit = () => {
    const found: Problems = {};
    const maxSessionsPerAccount = LIMIT.safeParse(/^\d+$/.test(limit.trim()) ? Number(limit) : NaN);
    if (name.trim() === '') found.name = 'Enter a name.';
    if (!maxSessionsPerAccount.success) {
      found.maxSessionsPerAccount = `Enter a whole number from 1 to ${(10_000).toLocaleString('en')}.`;
    }
    setProblems(found);
    if (!maxSessionsPerAccount.success || found.name !== undefined) return;
    const input = {
      name: name.trim(),
      accountIds,
      maxSessionsPerAccount: maxSessionsPerAccount.data,
    };
    const outcome = {
      onSuccess: () => {
        toast({ variant: 'success', title: `${input.name} was ${pool ? 'changed' : 'created'}` });
        onClose();
      },
      onError: (error: unknown) => {
        if (hasCode(error, 'conflict')) {
          setProblems({ name: sentence(errorMessage(error)) });
          return;
        }
        setProblems(
          Object.fromEntries(
            invalidFields(error).flatMap(({ path, message }) => {
              const [field = ''] = path.split('.');
              return ['name', 'maxSessionsPerAccount', 'accountIds'].includes(field)
                ? [[field, sentence(message)]]
                : [];
            }),
          ),
        );
      },
    };
    if (pool) update.mutate(input, outcome);
    else {
      const created = { ...input, harness };
      create.mutate({ input: created, idempotencyKey: idempotencyKey(created) }, outcome);
    }
  };

  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!command.isPending) submit();
      }}
    >
      <Field label="Name" required error={problems.name}>
        <Input
          autoComplete="off"
          maxLength={120}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setProblems(({ name: _name, ...others }) => others);
          }}
        />
      </Field>
      <Field label="Harness" required={!pool} hint={pool && 'The harness of a pool cannot be changed.'}>
        <Select
          value={harness}
          disabled={pool !== undefined}
          onValueChange={(value) => {
            setHarness(value as HarnessKind);
            setAccountIds([]);
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {[...new Set([...kinds, harness])].map((kind) => (
              <SelectItem key={kind} value={kind}>
                {HARNESS_NAMES[kind]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field
        label="Sessions for each account"
        required
        hint="How many one account may have at once. A session counts while it has a machine or a waiting message."
        error={problems.maxSessionsPerAccount}
      >
        <Input
          inputMode="numeric"
          autoComplete="off"
          className="sm:max-w-32"
          value={limit}
          onChange={(event) => {
            setLimit(event.target.value);
            setProblems(({ maxSessionsPerAccount: _limit, ...others }) => others);
          }}
        />
      </Field>
      <div role="group" aria-labelledby={`${id}-accounts`} className="grid gap-3">
        <p id={`${id}-accounts`} className="text-sm leading-none font-medium">
          Accounts
        </p>
        {accounts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            The organization has no {HARNESS_NAMES[harness]} account with an API key.{' '}
            <Link
              to="/o/$orgSlug/settings/harness-accounts"
              params={{ orgSlug: slug }}
              search={{ new: harness }}
              className="rounded-sm text-foreground underline underline-offset-4"
            >
              Add a shared account
            </Link>
          </p>
        ) : (
          <ul className="grid max-h-48 gap-3 overflow-y-auto rounded-lg border border-border p-3">
            {accounts.map((account) => (
              <li key={account.id} className="flex items-center gap-2">
                <Checkbox
                  id={`${id}-${account.id}`}
                  checked={accountIds.includes(account.id)}
                  onCheckedChange={(checked) => {
                    setAccountIds(
                      checked === true
                        ? [...accountIds, account.id]
                        : accountIds.filter((member) => member !== account.id),
                    );
                  }}
                />
                <Label htmlFor={`${id}-${account.id}`} className="wrap-anywhere">
                  {account.label}
                </Label>
                {account.removed && <Badge variant="outline">Removed</Badge>}
              </li>
            ))}
          </ul>
        )}
        {problems.accountIds && (
          <p role="alert" className="text-xs text-destructive">
            {problems.accountIds}
          </p>
        )}
      </div>
      {command.isError && Object.keys(problems).length === 0 && (
        <Alert variant="destructive" title={`The pool was not ${pool ? 'changed' : 'created'}`}>
          {sentence(errorMessage(command.error))}
        </Alert>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" loading={command.isPending}>
          {pool ? 'Save' : 'Create pool'}
        </Button>
      </DialogFooter>
    </form>
  );
}
