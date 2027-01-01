import type { ConnectorScope, ConnectorView, HarnessKind } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Avatar, Badge, Checkbox, cn, Label } from '@yoke/ui';
import { useId } from 'react';
import { useOrg } from '../shell/org-context.ts';
import { connectorProblem, SCOPE_NAMES } from './connectors.ts';

export interface ConnectorChoice {
  id: string;
  name: string;
  displayName: string;
  scope: ConnectorScope;
  /** Why it cannot be used, or null. */
  problem: string | null;
  /** The person can solve the problem by adding a credential, or by signing in. */
  canAddCredential: boolean;
  signsIn?: boolean;
  /** The harness connects to it, and not the gateway. */
  ofHarness?: boolean;
}

/** `harness`: of the session that it is chosen for. */
export function choiceOf(connector: ConnectorView, harness?: HarnessKind): ConnectorChoice {
  const { id, name, displayName, scope, harnesses } = connector;
  const problem = connectorProblem(connector, harness);
  const fits = !harnesses || !harness || harnesses.some((one) => one.harness === harness);
  return {
    ...{ id, name, displayName, scope, problem },
    signsIn: connector.auth === 'oauth',
    ofHarness: harnesses !== null,
    canAddCredential:
      connector.status === 'active' &&
      problem !== null &&
      fits &&
      (connector.credentialMode === 'per_user' || connector.manageable),
  };
}

export interface ConnectorChoicesProps {
  label: string;
  choices: ConnectorChoice[];
  selected: readonly string[];
  /** While a change is on its way. */
  busy?: boolean;
  onChange: (selected: string[]) => void;
  /** `rows`: the initials of each on the left and its box on the right, for a narrow column. */
  layout?: 'list' | 'rows';
  className?: string;
}

/** What cannot be used cannot be chosen, but what is chosen can always be taken away. */
export function ConnectorChoices({
  label,
  choices,
  selected,
  busy = false,
  onChange,
  layout = 'list',
  className,
}: ConnectorChoicesProps) {
  return (
    <ul aria-label={label} className={cn('grid gap-3', className)}>
      {choices.map((choice) => (
        <Choice
          key={choice.id}
          choice={choice}
          checked={selected.includes(choice.id)}
          busy={busy}
          inRow={layout === 'rows'}
          onCheckedChange={(checked) => {
            onChange(checked ? [...selected, choice.id] : selected.filter((id) => id !== choice.id));
          }}
        />
      ))}
    </ul>
  );
}

/** To where the person can solve the problem, if they can. */
export function CredentialLink({
  choice: { id, displayName, canAddCredential, signsIn = false },
}: {
  choice: ConnectorChoice;
}) {
  const { slug } = useOrg();
  return (
    canAddCredential && (
      <Link
        to="/o/$orgSlug/settings/connectors/$connectorId"
        params={{ orgSlug: slug, connectorId: id }}
        aria-label={signsIn ? `Sign in to ${displayName}` : `Add a credential for ${displayName}`}
        className="touch-target relative justify-self-start rounded-sm text-xs text-foreground underline underline-offset-4"
      >
        {signsIn ? 'Sign in' : 'Add a credential'}
      </Link>
    )
  );
}

function Choice({
  choice,
  checked,
  busy,
  inRow,
  onCheckedChange,
}: {
  choice: ConnectorChoice;
  checked: boolean;
  busy: boolean;
  inRow: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const { name, displayName, scope, problem, ofHarness } = choice;
  const inputId = useId();
  const hintId = `${inputId}-hint`;
  const box = (
    <Checkbox
      id={inputId}
      aria-describedby={hintId}
      checked={checked}
      // Not `disabled` while busy: that would take the focus away.
      aria-disabled={busy}
      disabled={problem !== null && !checked}
      onCheckedChange={(next) => {
        if (!busy) onCheckedChange(next === true);
      }}
    />
  );
  const notUsable = problem !== null && checked && <Badge variant="warning">Not usable</Badge>;
  return (
    <li className="flex items-start gap-2">
      {inRow ? <Avatar decorative size="sm" name={displayName} /> : box}
      <div className={cn('grid min-w-0 gap-1 pt-px', inRow && 'flex-1 justify-items-start pt-0.5')}>
        <Label htmlFor={inputId} className="wrap-anywhere">
          {displayName}
        </Label>
        <p id={hintId} className="text-xs text-muted-foreground wrap-anywhere">
          <span className="font-mono">{name}</span>, {SCOPE_NAMES[scope].toLowerCase()}
          {ofHarness && ', connects from the harness'}
          {problem && `, ${problem}`}
        </p>
        <CredentialLink choice={choice} />
        {inRow && notUsable}
      </div>
      {inRow ? box : notUsable && <div className="ml-auto shrink-0">{notUsable}</div>}
    </li>
  );
}
