import type { SecretBindingView, Session } from '@yoke/contracts';
import { Alert } from '@yoke/ui';
import { errorMessage } from '../../api/api-error.ts';
import {
  usePutSessionSecretBindings,
  useSecretBindings,
  useSessionSecretBindings,
} from '../../api/secrets-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { sentence } from '../../lib/format.ts';
import { Delivered } from '../secrets/binding-list.tsx';
import { SecretChoices } from '../secrets/secret-choices.tsx';
import { bindingProblem, EXPOSURE } from '../secrets/secrets.ts';
import { DetailsSection } from './details-section.tsx';

interface SecretsSectionProps {
  org: string;
  session: Session;
  access: SessionAccess;
}

/** The names of what the next turn gets, never a value, and for the owner a way to choose. */
export function SecretsSection({ org, session, access }: SecretsSectionProps) {
  const bindings = useSessionSecretBindings(org, session.id);
  const canChange = access === 'write' && session.status === 'open';
  const offered = useSecretBindings(org, { projectId: session.projectId, enabled: canChange });
  const given = bindings.data?.items;
  if (!given) {
    if (!bindings.isError) return null;
    return (
      <DetailsSection title="Connections">
        <Alert variant="destructive" title="The secrets could not be loaded">
          {errorMessage(bindings.error)}
        </Alert>
      </DetailsSection>
    );
  }
  const always = given.filter(({ mode }) => mode === 'always');
  const optional = given.filter(({ mode }) => mode === 'optional');
  // What can be chosen may not have loaded. What the session has can be taken away all the same.
  const choices = offered.data?.items.filter(({ mode }) => mode === 'optional') ?? optional;
  const cannotOffer = canChange && offered.isError && !offered.data;
  // Most sessions have none, and then there is nothing to say about them.
  if (given.length === 0 && !cannotOffer && !(canChange && choices.length > 0)) return null;
  return (
    <DetailsSection title="Connections">
      {always.length > 0 && <Names label="Given to every session here" bindings={always} />}
      {cannotOffer && (
        <Alert variant="destructive" title="Other secrets could not be loaded">
          {errorMessage(offered.error)}
        </Alert>
      )}
      {canChange
        ? choices.length > 0 && (
            <Choose
              org={org}
              sessionId={session.id}
              choices={choices}
              chosen={optional.map(({ id }) => id)}
            />
          )
        : optional.length > 0 && <Names label="Chosen for this session" bindings={optional} />}
      {given.length > 0 && <p className="text-xs text-muted-foreground">{EXPOSURE}</p>}
    </DetailsSection>
  );
}

function Names({ label, bindings }: { label: string; bindings: SecretBindingView[] }) {
  return (
    <div className="grid grid-cols-1 gap-2">
      <h3 className="text-xs text-muted-foreground">{label}</h3>
      <ul aria-label={label} className="grid grid-cols-1 gap-3">
        {bindings.map((binding) => {
          const problem = bindingProblem(binding);
          return (
            <li key={binding.id} className="grid gap-1">
              <Delivered delivery={binding.delivery} />
              <span className="text-xs text-muted-foreground wrap-anywhere">
                From {binding.source.name}
                {problem && `, ${problem}: turns fail until it is enabled`}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Choose({
  org,
  sessionId,
  choices,
  chosen,
}: {
  org: string;
  sessionId: string;
  choices: SecretBindingView[];
  chosen: string[];
}) {
  const put = usePutSessionSecretBindings(org, sessionId);
  return (
    <div className="grid grid-cols-1 gap-2">
      <h3 className="text-xs text-muted-foreground">You can choose</h3>
      <SecretChoices
        label="Optional connections"
        bindings={choices}
        selected={chosen}
        busy={put.isPending}
        onChange={(selected) => {
          put.mutate(selected);
        }}
      />
      <p className="text-xs text-muted-foreground">A change counts from the next turn on.</p>
      {put.isError && (
        <Alert variant="destructive" title="The secrets were not changed">
          {sentence(errorMessage(put.error))}
        </Alert>
      )}
    </div>
  );
}
