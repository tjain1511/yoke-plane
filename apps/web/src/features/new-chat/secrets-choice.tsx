import type { SecretBindingView } from '@yoke/contracts';
import { Popover, PopoverContent, PopoverTrigger } from '@yoke/ui';
import { KeyRound, TriangleAlert } from 'lucide-react';
import { useSecretBindings } from '../../api/secrets-queries.ts';
import { useNow } from '../../lib/use-now.ts';
import { ChoiceButton } from '../models/choice-button.tsx';
import { ConnectionAction } from '../secrets/connection-action.tsx';
import { SecretChoices } from '../secrets/secret-choices.tsx';
import { connectionTrouble, signInEnd } from '../secrets/secrets.ts';
import { useOrg } from '../shell/org-context.ts';
import { Section } from './section.tsx';

export interface SecretsChoiceProps {
  projectId: string | undefined;
  selected: string[];
  onChange: (selected: string[]) => void;
  /** Those that the session would have by default and goes without. */
  leftOut: string[];
  onLeaveOut: (leftOut: string[]) => void;
  /** The choice was refused. */
  invalid: boolean;
  className?: string;
}

const countOf = (count: number) =>
  count === 0 ? 'No connections' : `${String(count)} ${count === 1 ? 'connection' : 'connections'}`;

/**
 * What sessions of the project get, and what they can have besides. Not there where it has none, or where they could not be loaded: they
 * can be chosen later, in the details of the session.
 */
export function SecretsChoice({
  projectId,
  selected,
  onChange,
  leftOut,
  onLeaveOut,
  invalid,
  className,
}: SecretsChoiceProps) {
  const { slug, access } = useOrg();
  const now = useNow();
  const enabled = access.useSecrets && projectId !== undefined;
  const items = useSecretBindings(slug, { projectId: projectId ?? '', enabled }).data?.items ?? [];
  const always = items.filter(({ mode }) => mode === 'always');
  const optional = items.filter(({ mode }) => mode === 'optional');
  if (!enabled || items.length === 0) return null;
  const isGiven = ({ id, mode }: SecretBindingView) =>
    mode === 'always' ? !leftOut.includes(id) : selected.includes(id);
  const given = items.filter(isGiven);
  const trouble = connectionTrouble(given);
  const ending = given
    .map(({ source }) => ({ name: source.name, end: signInEnd(source.signIn, now) }))
    .find(({ end }) => end !== null);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <ChoiceButton
          label="Connections"
          value={countOf(given.length)}
          fullValue={trouble === null ? countOf(given.length) : `${countOf(given.length)}. ${trouble}`}
          hint={
            trouble !== null
              ? `${trouble}. The session starts without it.`
              : ending?.end
                ? `${ending.name}: ${ending.end.text}`
                : 'Values that programs in the machine can read'
          }
          icon={trouble === null ? KeyRound : TriangleAlert}
          invalid={invalid}
          className={className}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Connections"
        className="max-h-[min(--spacing(80),var(--radix-popover-content-available-height))] w-96 overflow-y-auto"
      >
        <Section
          title="Connections"
          hint="Read anew for every turn. Anything that runs in the machine during a turn can read them."
        >
          {always.length > 0 && (
            <>
              <p className="text-xs text-muted-foreground">
                Given to every session. Leave out what this one should not have.
              </p>
              <SecretChoices
                label="Given to every session"
                byDefault
                bindings={always}
                selected={always.filter(isGiven).map(({ id }) => id)}
                actionFor={({ source }) => <ConnectionAction source={source} access="write" />}
                onChange={(kept) => {
                  onLeaveOut(always.flatMap(({ id }) => (kept.includes(id) ? [] : id)));
                }}
              />
            </>
          )}
          {optional.length > 0 && (
            <>
              {always.length > 0 && <p className="text-xs text-muted-foreground">You can choose</p>}
              <SecretChoices
                label="Optional connections"
                bindings={optional}
                selected={selected}
                actionFor={({ source }) => <ConnectionAction source={source} access="write" />}
                onChange={onChange}
              />
            </>
          )}
        </Section>
      </PopoverContent>
    </Popover>
  );
}
