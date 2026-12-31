import {
  Button,
  Card,
  CardContent,
  CardTitle,
  Checkbox,
  cn,
  CopyButton,
  LiveValue,
  PageHeader,
  Progress,
  ScrollEdge,
  Segments,
  Skeleton,
  Switch,
  TYPE,
  useArrivals,
  useChange,
  useGlide,
  useOutcome,
} from '@yoke/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { Row, Specimen } from './specimen.tsx';

const SURFACES = [
  { name: 'panel', className: 'bg-panel', use: 'Beside the page: the sidebar' },
  { name: 'background', className: 'bg-background', use: 'The page' },
  { name: 'card', className: 'bg-card shadow-xs', use: 'What belongs together on a page' },
  { name: 'raised', className: 'bg-raised shadow-sm', use: 'What a hand uses: a button, the message box' },
  { name: 'popover', className: 'bg-popover shadow-md', use: 'What lies over the page for a moment' },
];
const HEIGHTS = [
  { name: '0', className: '', use: 'A row, a table, a panel' },
  { name: '1 · shadow-xs', className: 'shadow-xs', use: 'Cards, buttons, the chosen tab' },
  { name: '2 · shadow-sm', className: 'shadow-sm', use: 'The message box, a card under a pointer' },
  { name: '3 · shadow-md', className: 'shadow-md', use: 'Menus, popovers, the way back to the latest' },
  { name: '4 · shadow-lg', className: 'shadow-lg', use: 'Dialogs, sheets, messages at the edge' },
];
const TYPES = [
  { role: 'page', text: 'The title of a page' },
  { role: 'dialog', text: 'The title of a dialog' },
  { role: 'section', text: 'A section, or a card' },
  { role: 'label', text: 'A field, a row, a button' },
  { role: 'body', text: 'What there is to read' },
  { role: 'meta', text: 'A time, a hint, a count' },
] as const;
const CURVES = [
  { name: 'standard', duration: 'normal', use: 'From one place to another' },
  { name: 'enter', duration: 'normal', use: 'Onto the page' },
  { name: 'exit', duration: 'fast', use: 'Off the page' },
  { name: 'spring', duration: 'slow', use: 'A sheet, and a small mark such as a check' },
];

/** Every token of depth and motion, and what uses them, to look at in both themes. */
export function MotionPage() {
  useDocumentTitle('Elevation and motion');
  return (
    <>
      <PageHeader
        title="Elevation and motion"
        description="How high things lie, how they move, and how the app answers a hand."
      />
      <div className="grid gap-12">
        <Specimen as="h2" title="Surfaces, the lowest first">
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {SURFACES.map(({ name, className, use }) => (
              <li key={name} className={cn('grid gap-1 rounded-xl border border-border p-4', className)}>
                <span className={TYPE.label}>{name}</span>
                <span className={TYPE.meta}>{use}</span>
              </li>
            ))}
          </ul>
        </Specimen>
        <Specimen as="h2" title="Heights">
          <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-5">
            {HEIGHTS.map(({ name, className, use }) => (
              <li
                key={name}
                className={cn(
                  'grid min-h-24 content-start gap-1 rounded-xl border border-border bg-card p-4',
                  className,
                )}
              >
                <span className={TYPE.label}>{name}</span>
                <span className={TYPE.meta}>{use}</span>
              </li>
            ))}
          </ul>
        </Specimen>
        <Specimen as="h2" title="Text, by what it is for">
          <ul className="grid gap-3">
            {TYPES.map(({ role, text }) => (
              <li key={role} className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
                <span className="w-16 font-mono text-xs text-muted-foreground">{role}</span>
                <span className={TYPE[role]}>{text}</span>
              </li>
            ))}
          </ul>
        </Specimen>
        <Specimen as="h2" title="Curves">
          <Curves />
        </Specimen>
        <div className="grid gap-12 lg:grid-cols-2">
          <Specimen as="h2" title="Answers to a hand">
            <Answers />
          </Specimen>
          <Specimen as="h2" title="A list that changes">
            <Changing />
          </Specimen>
          <Specimen as="h2" title="A bar over what scrolls">
            <Scrolling />
          </Specimen>
          <Specimen as="h2" title="From a shape to what it stands for">
            <Loading />
          </Specimen>
        </div>
      </div>
    </>
  );
}

function Curves() {
  const [there, setThere] = useState(false);
  return (
    <div className="grid justify-items-start gap-4">
      <ul className="grid w-full max-w-lg gap-4">
        {CURVES.map(({ name, duration, use }) => (
          <li key={name} className="grid gap-1.5">
            <span className="font-mono text-xs">
              ease-{name} <span className="font-sans text-muted-foreground">{use}</span>
            </span>
            <span className="rounded-md bg-muted p-1">
              {/* As wide as the way, so that its own width is how far it goes. */}
              <span
                aria-hidden
                className="block w-[calc(100%-1.5rem)] transition-transform"
                style={{
                  transform: there ? 'translateX(100%)' : 'none',
                  transitionDuration: `var(--duration-${duration})`,
                  transitionTimingFunction: `var(--easing-${name})`,
                }}
              >
                <span className="block size-6 rounded-sm bg-brand" />
              </span>
            </span>
          </li>
        ))}
      </ul>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setThere(!there);
        }}
      >
        Move them
      </Button>
    </div>
  );
}

type Status = 'idle' | 'pending' | 'success' | 'error';

function Trying({ children, ends }: { children: ReactNode; ends: Status }) {
  const [status, setStatus] = useState<Status>('idle');
  const outcome = useOutcome({ status });
  useEffect(() => {
    if (status !== 'pending') return;
    const timer = setTimeout(() => {
      setStatus(ends);
    }, 700);
    return () => {
      clearTimeout(timer);
    };
  }, [status, ends]);
  return (
    <Button
      variant="outline"
      loading={status === 'pending'}
      outcome={outcome}
      onClick={() => {
        setStatus('pending');
      }}
    >
      {children}
    </Button>
  );
}

function Answers() {
  const [view, setView] = useState<'day' | 'week' | 'month'>('day');
  const [used, setUsed] = useState(42);
  return (
    <div className="grid justify-items-start gap-5">
      <Row>
        <Trying ends="success">Save it</Trying>
        <Trying ends="error">Fail at it</Trying>
        <CopyButton value="yoke" label="Copy the name" />
      </Row>
      <Segments
        label="Show by"
        value={view}
        options={[
          ['day', 'Day'],
          ['week', 'Week'],
          ['month', 'Month'],
        ]}
        onChange={setView}
      />
      <Row>
        <Checkbox aria-label="Choose it" defaultChecked />
        <Switch aria-label="Turn it on" defaultChecked />
      </Row>
      <div className="grid w-full max-w-xs gap-2">
        <div className="flex items-center justify-between">
          <LiveValue className={TYPE.label}>{`${String(used)}% used`}</LiveValue>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setUsed((used + 17) % 100);
            }}
          >
            Use more
          </Button>
        </div>
        <Progress label="Used" value={used} />
      </div>
    </div>
  );
}

const ROWS = ['Working', 'Waiting', 'Ready', 'Asleep'];

function ChangingRow({ name, isDone, onRemove }: { name: string; isDone: boolean; onRemove: () => void }) {
  return (
    <li
      {...useChange(isDone)}
      className="arrive highlight flex items-center justify-between gap-2 rounded-md px-3 py-1 text-sm"
    >
      {name}
      {isDone ? ', done' : ''}
      <Button size="sm" variant="ghost" aria-label={`Remove ${name}`} onClick={onRemove}>
        Remove
      </Button>
    </li>
  );
}

function Changing() {
  const [rows, setRows] = useState(ROWS);
  const [done, setDone] = useState<string[]>([]);
  const glide = useGlide();
  const [first] = rows;
  return (
    <div className="grid justify-items-start gap-3">
      <ul
        ref={glide}
        {...useArrivals(true)}
        aria-label="Example rows"
        className="relative grid w-full max-w-xs gap-1"
      >
        {rows.map((name) => (
          <ChangingRow
            key={name}
            name={name}
            isDone={done.includes(name)}
            onRemove={() => {
              setRows(rows.filter((row) => row !== name));
            }}
          />
        ))}
      </ul>
      <Row>
        <Button
          size="sm"
          variant="outline"
          disabled={first === undefined}
          onClick={() => {
            if (first !== undefined) {
              setDone(done.includes(first) ? done.filter((row) => row !== first) : [...done, first]);
            }
          }}
        >
          Change the first
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setRows(ROWS);
          }}
        >
          Put all back
        </Button>
      </Row>
    </div>
  );
}

function Scrolling() {
  return (
    <div className="w-full max-w-xs overflow-hidden rounded-xl border border-border bg-card">
      <div className={cn('border-b border-border px-4 py-2', TYPE.label)}>A bar</div>
      <div tabIndex={0} role="region" aria-label="Example text" className="h-28 overflow-y-auto px-4">
        <ScrollEdge className="-mx-4" />
        {Array.from({ length: 8 }, (_, index) => (
          <p key={index} className="py-1.5 text-sm text-muted-foreground">
            Line {index + 1}
          </p>
        ))}
        <ScrollEdge side="bottom" className="-mx-4" />
      </div>
    </div>
  );
}

function Loading() {
  const [isThere, setIsThere] = useState(true);
  return (
    <div className="grid justify-items-start gap-3">
      <Card className="w-full max-w-xs">
        <CardContent className="h-12">
          {isThere ? (
            <div className="grid animate-fade-in gap-1">
              <CardTitle as="h3">Team account</CardTitle>
              <p className={TYPE.meta}>Used 3 minutes ago</p>
            </div>
          ) : (
            <div aria-hidden className="grid gap-2 pt-1">
              <Skeleton className="w-1/2" />
              <Skeleton className="h-3 w-3/4" />
            </div>
          )}
        </CardContent>
      </Card>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          setIsThere(!isThere);
        }}
      >
        {isThere ? 'Load it again' : 'Show it'}
      </Button>
    </div>
  );
}
