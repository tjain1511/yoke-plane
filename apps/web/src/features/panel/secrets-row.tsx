import type { SecretBindingView, Session } from '@yoke/contracts';
import { Alert, cn, LoadingRows } from '@yoke/ui';
import { Plug } from 'lucide-react';
import { errorMessage } from '../../api/api-error.ts';
import {
  usePutSessionSecretBindings,
  useSecretBindings,
  useSessionSecretBindings,
} from '../../api/secrets-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { sentence } from '../../lib/format.ts';
import { useNow } from '../../lib/use-now.ts';
import { Delivered } from '../secrets/binding-list.tsx';
import { ConnectionAction } from '../secrets/connection-action.tsx';
import { SecretChoices } from '../secrets/secret-choices.tsx';
import { SessionGithubTokenRow } from '../secrets/github-token.tsx';
import {
  bindingProblem,
  CHANGE,
  connectionTrouble,
  deliveryText,
  EXPOSURE,
  signInEnd,
} from '../secrets/secrets.ts';
import { ExpandableRow, namesOf, type RowState } from './panel-row.tsx';

interface SecretsRowProps extends RowState {
  org: string;
  session: Session;
  access: SessionAccess;
}

/** The names of what the session gets, never a value, and for the owner a way to choose. */
export function SecretsRow({ org, session, access, ...row }: SecretsRowProps) {
  const bindings = useSessionSecretBindings(org, session.id);
  const canChange = access === 'write' && session.status === 'open';
  const put = usePutSessionSecretBindings(org, session.id);
  const offered = useSecretBindings(org, { projectId: session.projectId, enabled: canChange });
  if (!bindings.data) {
    if (!canChange && !bindings.isError) return null;
    return (
      <ExpandableRow
        {...row}
        icon={Plug}
        label="Connections"
        summary={bindings.isError ? 'Not loaded' : ''}
        problem={bindings.isError ? 'They could not be loaded' : null}
      >
        {bindings.isError ? (
          <Alert variant="destructive" title="The secrets could not be loaded">
            {errorMessage(bindings.error)}
          </Alert>
        ) : (
          <LoadingRows label="Loading the connections" rows={2} />
        )}
      </ExpandableRow>
    );
  }
  const { items: given, leftOut, availability, outdatedMachine, githubToken } = bindings.data;
  const hasToken = githubToken.state === 'given';
  // What its owner has and the session does not is of use to nobody else.
  const showsToken = hasToken || (canChange && githubToken.state !== 'no_account');
  if (given.length === 0 && !hasToken && !canChange) return null;
  const always = given.filter(({ mode }) => mode === 'always');
  const optional = given.filter(({ mode }) => mode === 'optional');
  // Each where it was before somebody left it out.
  const defaults = [...always, ...leftOut].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  // What can be chosen may not have loaded. What the session has can be taken away all the same.
  const choices = offered.data?.items.filter(({ mode }) => mode === 'optional') ?? optional;
  const cannotOffer = canChange && offered.isError && !offered.data;
  return (
    <ExpandableRow
      {...row}
      icon={Plug}
      label="Connections"
      summary={namesOf([
        ...given.map(({ delivery }) => deliveryText(delivery)),
        ...(hasToken ? ['GITHUB_TOKEN'] : []),
      ])}
      count={given.length + (hasToken ? 1 : 0)}
      problem={connectionTrouble(given)}
    >
      {!canChange && always.length > 0 && (
        <Names label="Given to every session here" bindings={always} access={access} />
      )}
      {given.length === 0 &&
        !cannotOffer &&
        defaults.length + choices.length === 0 &&
        !showsToken &&
        (offered.isPending ? (
          <LoadingRows label="Loading the connections" rows={2} />
        ) : (
          <p>There are no connections available for this session.</p>
        ))}
      {cannotOffer && (
        <Alert variant="destructive" title="Other secrets could not be loaded">
          {errorMessage(offered.error)}
        </Alert>
      )}
      {canChange
        ? defaults.length + choices.length > 0 && (
            <Choose
              put={put}
              access={access}
              defaults={defaults}
              leftOut={leftOut.map(({ id }) => id)}
              choices={choices}
              chosen={optional.map(({ id }) => id)}
            />
          )
        : optional.length > 0 && (
            <Names label="Chosen for this session" bindings={optional} access={access} />
          )}
      {!canChange && leftOut.length > 0 && (
        <p className="text-xs text-muted-foreground wrap-anywhere">
          Left out of this session: {leftOut.map(({ delivery }) => deliveryText(delivery)).join(', ')}.
        </p>
      )}
      {showsToken && (
        <SessionGithubTokenRow
          token={githubToken}
          canChange={canChange}
          busy={put.isPending}
          onChange={(wanted) => {
            put.mutate({ bindingIds: optional.map(({ id }) => id), githubToken: wanted });
          }}
        />
      )}
      {canChange && defaults.length + choices.length + (showsToken ? 1 : 0) > 0 && (
        <p className="text-xs text-muted-foreground">{CHANGE[availability]}</p>
      )}
      {put.isError && (
        <Alert variant="destructive" title="The secrets were not changed">
          {sentence(errorMessage(put.error))}
        </Alert>
      )}
      {(given.length > 0 || hasToken) && (
        <p className="text-xs text-muted-foreground">{EXPOSURE[availability]}</p>
      )}
      {outdatedMachine && (given.length > 0 || hasToken) && (
        <Alert title="This machine gets them only in turns">
          It is from before values were on the whole machine. The next machine of this session has them
          everywhere.
        </Alert>
      )}
    </ExpandableRow>
  );
}

function Names({
  label,
  bindings,
  access,
}: {
  label: string;
  bindings: SecretBindingView[];
  access: SessionAccess;
}) {
  const now = useNow();
  return (
    <div className="grid grid-cols-1 gap-2">
      <h5 className="text-xs text-muted-foreground">{label}</h5>
      <ul aria-label={label} className="grid grid-cols-1 gap-3">
        {bindings.map((binding) => {
          const { source } = binding;
          const state = bindingProblem(binding) ?? signInEnd(source.signIn, now)?.text;
          return (
            <li key={binding.id} className="grid gap-1">
              <Delivered delivery={binding.delivery} />
              <span className="text-xs text-muted-foreground wrap-anywhere">
                From {source.name}
                {state !== undefined && (
                  <>
                    {', '}
                    <span className={cn(source.problem && 'text-warning')}>{state}</span>
                  </>
                )}
                {source.problem && (
                  <>
                    {'. '}
                    <ConnectionAction source={source} access={access} />
                  </>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Choose({
  put,
  access,
  defaults,
  leftOut,
  choices,
  chosen,
}: {
  put: ReturnType<typeof usePutSessionSecretBindings>;
  access: SessionAccess;
  /** Given without being chosen, also those that were left out. */
  defaults: SecretBindingView[];
  leftOut: string[];
  choices: SecretBindingView[];
  chosen: string[];
}) {
  const shared = {
    busy: put.isPending,
    actionFor: ({ source }: SecretBindingView) => <ConnectionAction source={source} access={access} />,
  };
  return (
    <div className="grid grid-cols-1 gap-2">
      {defaults.length > 0 && (
        <>
          <h5 className="text-xs text-muted-foreground">Given to every session here</h5>
          <SecretChoices
            {...shared}
            label="Given to every session here"
            byDefault
            bindings={defaults}
            selected={defaults.flatMap(({ id }) => (leftOut.includes(id) ? [] : id))}
            onChange={(kept) => {
              put.mutate({
                bindingIds: chosen,
                leftOutBindingIds: defaults.flatMap(({ id }) => (kept.includes(id) ? [] : id)),
              });
            }}
          />
        </>
      )}
      {choices.length > 0 && (
        <>
          <h5 className="text-xs text-muted-foreground">You can choose</h5>
          <SecretChoices
            {...shared}
            label="Optional connections"
            bindings={choices}
            selected={chosen}
            onChange={(selected) => {
              put.mutate({ bindingIds: selected, leftOutBindingIds: leftOut });
            }}
          />
        </>
      )}
    </div>
  );
}
