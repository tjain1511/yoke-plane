import { Button } from '@yoke/ui';
import { useState } from 'react';
import { Row, Specimen } from './specimen.tsx';

const COLOURS = [
  'background',
  'panel',
  'foreground',
  'card',
  'card-foreground',
  'raised',
  'thumb',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'destructive-foreground',
  'success',
  'success-foreground',
  'warning',
  'warning-foreground',
  'info',
  'info-foreground',
  'brand',
  'brand-foreground',
  'brand-strong',
  'brand-muted',
  'brand-subtle',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-rest',
  'border',
  'input',
  'ring',
];
const RADII = ['rounded-sm', 'rounded-md', 'rounded-lg', 'rounded-xl', 'rounded-full'];
const SHADOWS = ['shadow-xs', 'shadow-sm', 'shadow-md', 'shadow-lg'];
const TYPE_SCALE = ['text-xs', 'text-sm', 'text-base', 'text-lg', 'text-xl', 'text-2xl', 'text-3xl'];
const DURATIONS = [
  { name: 'fast', use: 'Answers a hand: hover, press, menus, and everything that leaves' },
  { name: 'normal', use: 'Appears: a page, a message, a dialog' },
  { name: 'slow', use: 'Crosses the screen: a drawer, a sheet' },
];

function Durations() {
  const [there, setThere] = useState(false);
  return (
    <div className="grid justify-items-start gap-4">
      <ul className="grid w-full max-w-lg gap-4">
        {DURATIONS.map(({ name, use }) => (
          <li key={name} className="grid gap-1.5">
            <span className="font-mono text-xs">
              duration-{name} <span className="font-sans text-muted-foreground">{use}</span>
            </span>
            <span className="flex rounded-md bg-muted p-1">
              <span
                aria-hidden
                className="min-w-0 basis-0 transition-[flex-grow]"
                style={{ flexGrow: there ? 1 : 0, transitionDuration: `var(--duration-${name})` }}
              />
              <span aria-hidden className="size-6 shrink-0 rounded-sm bg-brand" />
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

export function TokensSection() {
  return (
    <div className="grid gap-8">
      <Specimen title="Colours">
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {COLOURS.map((name) => (
            <li key={name} className="grid gap-1.5">
              <div
                className="h-12 rounded-md border border-border"
                style={{ backgroundColor: `var(--${name})` }}
              />
              <span className="font-mono text-xs wrap-anywhere text-muted-foreground">{name}</span>
            </li>
          ))}
        </ul>
      </Specimen>
      <Specimen title="Radius">
        <Row>
          {RADII.map((name) => (
            <div
              key={name}
              className={`flex size-24 items-center justify-center border border-input bg-muted text-xs ${name}`}
            >
              {name.replace('rounded-', '')}
            </div>
          ))}
        </Row>
      </Specimen>
      <Specimen title="Shadow">
        <div className="flex flex-wrap gap-6">
          {SHADOWS.map((name) => (
            <div
              key={name}
              className={`flex size-24 items-center justify-center rounded-lg border border-border bg-card text-xs ${name}`}
            >
              {name.replace('shadow-', '')}
            </div>
          ))}
        </div>
      </Specimen>
      <Specimen title="Motion">
        <Durations />
      </Specimen>
      <Specimen title="Type">
        <div className="grid gap-2">
          {TYPE_SCALE.map((name) => (
            <p key={name} className={`truncate ${name}`}>
              {name} · The machine is ready
            </p>
          ))}
          <p className="font-mono text-sm">font-mono · session.machine.running</p>
        </div>
      </Specimen>
    </div>
  );
}
