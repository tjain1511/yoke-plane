import { Button, cn, IconButton, Input } from '@yoke/ui';
import { Plus, X } from 'lucide-react';
import type { PriceDraft } from './setting-draft.ts';

const AMOUNTS = [
  ['input', 'Input'],
  ['cacheRead', 'From cache'],
  ['cacheWrite', 'To cache'],
  ['output', 'Output'],
] as const satisfies [keyof PriceDraft, string][];

export interface PricesFieldProps {
  rows: readonly PriceDraft[];
  error: string | undefined;
  onChange: (rows: PriceDraft[]) => void;
}

const COLUMNS = 'sm:grid-cols-[minmax(0,2.5fr)_repeat(4,minmax(0,1fr))_2rem]';

/** A price list: one line for each model, or on a phone the name above its amounts. */
export function PricesField({ rows, error, onChange }: PricesFieldProps) {
  const change = (id: number, part: Partial<PriceDraft>) => {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...part } : row)));
  };
  return (
    <fieldset className="grid min-w-0 gap-3">
      <legend className="mb-2 text-sm font-medium">US dollars for a million tokens</legend>
      <p className="text-xs text-muted-foreground">
        Name models as the harness does. With * at the end, a name stands for all that start so, and the most
        exact one counts. An empty cache price is the same as input.
      </p>
      <div aria-hidden className={cn('hidden gap-2 text-xs text-muted-foreground sm:grid', COLUMNS)}>
        <span>Model</span>
        {AMOUNTS.map(([key, label]) => (
          <span key={key}>{label}</span>
        ))}
      </div>
      {rows.length === 0 && <p className="text-sm">No model has a price.</p>}
      {rows.map((row) => {
        const name = row.model.trim() || 'the new model';
        return (
          <div
            key={row.id}
            role="group"
            aria-label={name}
            className={cn('grid grid-cols-[repeat(4,minmax(0,1fr))_2rem] items-end gap-2', COLUMNS)}
          >
            <Input
              aria-label="Model"
              autoComplete="off"
              spellCheck={false}
              placeholder="gpt-7*"
              className="col-span-full font-mono text-xs sm:col-span-1"
              value={row.model}
              onChange={(event) => {
                change(row.id, { model: event.target.value });
              }}
            />
            {AMOUNTS.map(([key, label]) => (
              <label key={key} className="grid gap-1 text-xs text-muted-foreground">
                <span className="truncate sm:sr-only">{label}</span>
                <Input
                  inputMode="decimal"
                  autoComplete="off"
                  className="px-2 text-foreground tabular-nums"
                  value={row[key]}
                  onChange={(event) => {
                    change(row.id, { [key]: event.target.value });
                  }}
                />
              </label>
            ))}
            <IconButton
              label={`Remove ${name}`}
              className="size-9 text-muted-foreground"
              onClick={() => {
                onChange(rows.filter(({ id }) => id !== row.id));
              }}
            >
              <X aria-hidden />
            </IconButton>
          </div>
        );
      })}
      <Button
        variant="outline"
        size="sm"
        className="justify-self-start"
        onClick={() => {
          const id = Math.max(-1, ...rows.map((row) => row.id)) + 1;
          onChange([...rows, { id, model: '', input: '', cacheRead: '', cacheWrite: '', output: '' }]);
        }}
      >
        <Plus aria-hidden />
        Add a model
      </Button>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
