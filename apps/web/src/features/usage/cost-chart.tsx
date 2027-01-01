import { cn } from '@yoke/ui';
import { type KeyboardEvent, useId, useState } from 'react';
import { formatUsd } from './amounts.ts';
import { axisTop, type ChartData, type Column } from './chart-data.ts';

const dayName = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const formatDay = (date: string) => dayName.format(new Date(date));

export interface CostChartProps {
  data: ChartData;
  /** What the amounts are, for example "Cost by day". */
  title: string;
}

/**
 * Amounts by day, stacked. Plain elements instead of a chart library: the columns stretch with the page, and
 * the text does not. One stop for the keyboard; the arrow keys go from day to day.
 */
export function CostChart({ data: { series, columns }, title }: CostChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const hint = useId();
  const top = axisTop(columns);
  const day = active === null ? undefined : columns[active];

  const onKeyDown = (event: KeyboardEvent) => {
    const last = columns.length - 1;
    const next = {
      ArrowLeft: Math.max(0, (active ?? columns.length) - 1),
      ArrowRight: Math.min(last, (active ?? -1) + 1),
      Home: 0,
      End: last,
      Escape: null,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(next);
  };

  return (
    <figure className="grid gap-3 rounded-lg border border-border bg-card p-4">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
        <span className="text-sm font-medium">{title}</span>
        {series.length > 1 && (
          <ul aria-label="Colours" className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {series.map(({ id, label, color }) => (
              <li key={id} className="inline-flex items-center gap-1.5">
                <span aria-hidden className={cn('size-2.5 rounded-xs', color)} />
                {label}
              </li>
            ))}
          </ul>
        )}
      </figcaption>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-xs text-muted-foreground tabular-nums">
        <div aria-hidden className="flex h-40 flex-col justify-between text-right leading-none">
          <span>{formatUsd(top)}</span>
          <span>{formatUsd(top / 2)}</span>
          <span>$0</span>
        </div>
        <div
          role="group"
          tabIndex={0}
          aria-label={title}
          aria-describedby={hint}
          className="relative h-40 border-b border-border"
          onKeyDown={onKeyDown}
          onBlur={() => {
            setActive(null);
          }}
          onPointerLeave={() => {
            setActive(null);
          }}
        >
          <span aria-hidden className="absolute inset-x-0 top-0 border-t border-border/60" />
          <span aria-hidden className="absolute inset-x-0 top-1/2 border-t border-border/60" />
          <div className="absolute inset-0 flex items-stretch">
            {columns.map((column, index) => (
              <div
                key={column.date}
                data-day={column.date}
                className={cn(
                  'flex min-w-0 flex-1 flex-col-reverse items-center gap-0.5',
                  active === index && 'bg-accent',
                )}
                onPointerEnter={() => {
                  setActive(index);
                }}
                onPointerDown={() => {
                  setActive(index);
                }}
              >
                {column.parts.map(({ series: { id, color }, value }) => (
                  <span
                    key={id}
                    className={cn('min-h-px w-3/4 max-w-6 last:rounded-t-sm', color)}
                    style={{ height: `${String((value / top) * 100)}%` }}
                  />
                ))}
              </div>
            ))}
          </div>
          {day && active !== null && (
            <DayDetails
              day={day}
              left={active < columns.length / 2}
              position={(active + 0.5) / columns.length}
            />
          )}
        </div>
        <span />
        <div aria-hidden className="flex justify-between pt-1.5">
          <span>{formatDay(columns[0]?.date ?? '')}</span>
          <span>{formatDay(columns.at(-1)?.date ?? '')}</span>
        </div>
      </div>
      <p id={hint} className="sr-only">
        Use the arrow keys to go from day to day. The table below has the sums.
      </p>
      <p aria-live="polite" className="sr-only">
        {day && describe(day)}
      </p>
    </figure>
  );
}

const describe = ({ date, total, parts }: Column) =>
  [
    `${formatDay(date)}: ${formatUsd(total)}`,
    ...(parts.length > 1 ? parts.map(({ series, value }) => `${series.label} ${formatUsd(value)}`) : []),
  ].join(', ');

function DayDetails({ day, left, position }: { day: Column; left: boolean; position: number }) {
  const beside = left ? position : 1 - position;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute top-1 z-10 grid w-max grid-cols-1 gap-1 rounded-md border border-border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-md"
      style={{
        [left ? 'left' : 'right']: `calc(${String(beside * 100)}% + 0.75rem)`,
        // Not past the edge of the chart: on a phone, less than half of it is beside a day in the middle.
        maxWidth: `min(14rem, ${String((1 - beside) * 100)}% - 0.75rem)`,
      }}
    >
      <span className="flex justify-between gap-4 font-medium">
        <span>{formatDay(day.date)}</span>
        <span>{formatUsd(day.total)}</span>
      </span>
      {day.parts.length > 1 &&
        // As they are stacked: the last one is on top.
        [...day.parts].reverse().map(({ series: { id, label, color }, value }) => (
          <span key={id} className="flex items-center gap-1.5">
            <span className={cn('size-2 shrink-0 rounded-xs', color)} />
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <span className="pl-2">{formatUsd(value)}</span>
          </span>
        ))}
    </div>
  );
}
