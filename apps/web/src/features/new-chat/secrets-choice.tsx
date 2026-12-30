import { Popover, PopoverContent, PopoverTrigger } from '@yoke/ui';
import { KeyRound } from 'lucide-react';
import { useSecretBindings } from '../../api/secrets-queries.ts';
import { ChoiceButton } from '../models/choice-button.tsx';
import { SecretChoices } from '../secrets/secret-choices.tsx';
import { deliveryText } from '../secrets/secrets.ts';
import { useOrg } from '../shell/org-context.ts';
import { Section } from './section.tsx';

export interface SecretsChoiceProps {
  projectId: string | undefined;
  selected: string[];
  onChange: (selected: string[]) => void;
  /** The choice was refused. */
  invalid: boolean;
  className?: string;
}

const countOf = (count: number) =>
  count === 0 ? 'No connections' : `${String(count)} ${count === 1 ? 'connection' : 'connections'}`;

/**
 * The optional secrets of the project. Not there where it has none, or where they could not be loaded: they
 * can be chosen later, in the details of the session.
 */
export function SecretsChoice({ projectId, selected, onChange, invalid, className }: SecretsChoiceProps) {
  const { slug, access } = useOrg();
  const enabled = access.useSecrets && projectId !== undefined;
  const items = useSecretBindings(slug, { projectId: projectId ?? '', enabled }).data?.items ?? [];
  const always = items.filter(({ mode }) => mode === 'always');
  const optional = items.filter(({ mode }) => mode === 'optional');
  if (!enabled || optional.length === 0) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <ChoiceButton
          label="Connections"
          value={countOf(selected.length)}
          hint="Values that programs in the machine can read"
          icon={KeyRound}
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
            <p className="wrap-anywhere text-muted-foreground">
              Given to every session: {always.map(({ delivery }) => deliveryText(delivery)).join(', ')}.
            </p>
          )}
          <SecretChoices
            label="Optional connections"
            bindings={optional}
            selected={selected}
            onChange={onChange}
          />
        </Section>
      </PopoverContent>
    </Popover>
  );
}
