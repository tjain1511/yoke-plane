import type { HarnessKind } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Popover, PopoverContent, PopoverTrigger, Skeleton } from '@yoke/ui';
import { Blocks } from 'lucide-react';
import { useConnectors } from '../../api/queries.ts';
import { choiceOf, ConnectorChoices } from '../connectors/connector-choices.tsx';
import { ChoiceButton } from '../models/choice-button.tsx';
import { useOrg } from '../shell/org-context.ts';
import { Section } from './section.tsx';

export interface ConnectorsChoiceProps {
  /** Of the session to be. Some connectors are only for some. */
  harness: HarnessKind | undefined;
  selected: string[];
  onChange: (selected: string[]) => void;
  /** The choice was refused. */
  invalid: boolean;
  className?: string;
}

const countOf = (count: number) =>
  count === 0 ? 'No connectors' : `${String(count)} ${count === 1 ? 'connector' : 'connectors'}`;

/** What the agent can call. Optional, so a session can start while they are loading or cannot be loaded. */
export function ConnectorsChoice({ harness, selected, onChange, invalid, className }: ConnectorsChoiceProps) {
  const { slug, access } = useOrg();
  const connectors = useConnectors(slug);
  if (!access.useConnectors) return null;
  // Those of plugins come with the plugin.
  const items = (connectors.data?.items ?? []).filter(({ plugin }) => plugin === null);
  const names = items.filter(({ id }) => selected.includes(id)).map(({ displayName }) => displayName);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <ChoiceButton
          label="Connectors"
          value={countOf(selected.length)}
          hint={names.length === 0 ? 'What the agent can call besides its own tools' : names.join(', ')}
          icon={Blocks}
          invalid={invalid}
          className={className}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Connectors"
        className="max-h-[min(--spacing(80),var(--radix-popover-content-available-height))] w-96 overflow-y-auto"
      >
        <Section
          title="Connectors"
          hint="What the agent can call, with your credentials. You can change it during the session."
        >
          {connectors.isPending ? (
            <div role="status">
              <span className="sr-only">Loading the connectors</span>
              <Skeleton className="w-1/2" />
            </div>
          ) : !connectors.data ? (
            <p className="text-muted-foreground">
              The connectors could not be loaded. You can add them later in the session.
            </p>
          ) : items.length === 0 ? (
            <p className="text-muted-foreground">
              There are none yet.{' '}
              <Link
                to="/o/$orgSlug/settings/connectors/new"
                params={{ orgSlug: slug }}
                className="rounded-sm text-foreground underline underline-offset-4"
              >
                Add a connector
              </Link>
            </p>
          ) : (
            <ConnectorChoices
              label="Connectors"
              choices={items.map((connector) => choiceOf(connector, harness))}
              selected={selected}
              onChange={onChange}
            />
          )}
        </Section>
      </PopoverContent>
    </Popover>
  );
}
