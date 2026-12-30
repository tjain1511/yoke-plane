import {
  BRAND_PALETTE,
  BrandLogo,
  BrandMark,
  type BrandMarkSize,
  BrandSpinner,
  BrandWorking,
  cn,
  EmptyState,
  PageHeader,
  type ResolvedTheme,
} from '@yoke/ui';
import type { ReactNode } from 'react';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { Specimen } from './specimen.tsx';

const SIZES: [BrandMarkSize, string][] = [
  ['xs', '16 px'],
  ['sm', '20 px'],
  ['md', '24 px'],
  ['lg', '32 px'],
  ['xl', '48 px'],
];

const COLOURS = [
  { name: 'ink', use: 'Stems and wordmark' },
  { name: 'orange', use: 'Left tile; in the logo only' },
  { name: 'blue', use: 'Right tile; the accent of the app' },
  { name: 'glyph', use: 'Signs on the tiles' },
  { name: 'pulseOrange', use: 'Pulse in the left stem' },
  { name: 'pulseBlue', use: 'Pulse in the right stem' },
] as const;

const ACCENT = [
  { name: 'brand', use: 'Focus ring, links, the icon of the current page' },
  { name: 'brand-strong', use: 'Text on a tint' },
  { name: 'brand-muted', use: 'Selected text' },
  { name: 'brand-subtle', use: 'Tint of an area' },
];

const RULES = [
  'Keep an eighth of the height free on every side of the logo.',
  'Use the logo from 20 px of height, and the symbol from 16 px. Up to 20 px the symbol has a simpler drawing.',
  'On light pages the stems are ink, on dark pages paper. The components change with the theme.',
  'Use one colour where the logo is not the subject: empty lists, print, a foreign background.',
  'The symbol moves only while something is loading or an agent works. Beside it stands text that says so.',
  'Do not turn it, stretch it, recolour it or write the name in another typeface beside it.',
];

/** A surface that keeps its theme whatever the page has. */
function Surface({
  theme,
  className,
  children,
}: {
  theme: ResolvedTheme;
  className?: string;
  children: ReactNode;
}) {
  const { ink } = BRAND_PALETTE[theme];
  return (
    <div
      className={cn('flex flex-wrap items-center gap-8 rounded-xl border border-border p-8', className)}
      style={{ backgroundColor: BRAND_PALETTE[theme === 'light' ? 'dark' : 'light'].ink, color: ink }}
    >
      {children}
    </div>
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-3">
      <div className="flex h-12 items-center">{children}</div>
      <span className="text-xs text-muted-foreground">{label}</span>
    </div>
  );
}

const Group = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-wrap gap-8 rounded-xl border border-border bg-card p-6">{children}</div>
);

/** The logo in every form the app has, and how to use it. The files are in assets/brand. */
export function BrandPage() {
  useDocumentTitle('Brand');
  return (
    <>
      <PageHeader
        title="Brand"
        description="The logo and what is made from it. Switch the theme in the top bar."
      />
      <div className="grid gap-10">
        <Specimen as="h2" title="Logo">
          <div className="grid gap-4 md:grid-cols-2">
            <Surface theme="light">
              <BrandLogo size="lg" theme="light" />
            </Surface>
            <Surface theme="dark">
              <BrandLogo size="lg" theme="dark" />
            </Surface>
          </div>
          <Group>
            <Labelled label="Small, 20 px">
              <BrandLogo size="sm" />
            </Labelled>
            <Labelled label="Medium, 28 px">
              <BrandLogo />
            </Labelled>
            <Labelled label="Large, 40 px">
              <BrandLogo size="lg" />
            </Labelled>
          </Group>
        </Specimen>

        <Specimen as="h2" title="Symbol">
          <Group>
            {SIZES.map(([size, label]) => (
              <Labelled key={size} label={label}>
                <BrandMark size={size} />
              </Labelled>
            ))}
          </Group>
          <Group>
            {SIZES.map(([size, label]) => (
              <Labelled key={size} label={`One colour, ${label}`}>
                <BrandMark size={size} variant="mono" />
              </Labelled>
            ))}
          </Group>
        </Specimen>

        <Specimen as="h2" title="Symbol at work">
          <Group>
            <Labelled label="Loading a page">
              <BrandSpinner label="Loading, as an example" />
            </Labelled>
            <Labelled label="Loading a panel">
              <BrandSpinner size="lg" label={null} />
            </Labelled>
            <Labelled label="Machine starting">
              <BrandWorking phase="starting" size="xl" />
            </Labelled>
            <Labelled label="Agent working">
              <BrandWorking size="xl" />
            </Labelled>
          </Group>
          <div className="grid gap-4 md:grid-cols-2">
            <Surface theme="light" className="justify-center">
              <BrandWorking size="xl" theme="light" />
              <BrandWorking size="xl" phase="starting" theme="light" />
            </Surface>
            <Surface theme="dark" className="justify-center">
              <BrandWorking size="xl" theme="dark" />
              <BrandWorking size="xl" phase="starting" theme="dark" />
            </Surface>
          </div>
        </Specimen>

        <Specimen as="h2" title="App icon and favicon">
          <Group>
            <Labelled label="App icon">
              <img src="/icon-192.png" alt="" className="size-12" />
            </Labelled>
            <Labelled label="Favicon, 32 px">
              <img src="/favicon.svg" alt="" className="size-8" />
            </Labelled>
            <Labelled label="Favicon, 16 px">
              <img src="/favicon.svg" alt="" className="size-4" />
            </Labelled>
          </Group>
        </Specimen>

        <Specimen as="h2" title="Colours of the logo">
          <ul className="grid grid-cols-2 gap-4 md:grid-cols-3">
            {COLOURS.map(({ name, use }) => (
              <li key={name} className="grid content-start gap-1.5">
                <div className="flex h-12 overflow-hidden rounded-md border border-border">
                  <div className="flex-1" style={{ backgroundColor: BRAND_PALETTE.light[name] }} />
                  <div className="flex-1" style={{ backgroundColor: BRAND_PALETTE.dark[name] }} />
                </div>
                <span className="font-mono text-xs wrap-anywhere">
                  {BRAND_PALETTE.light[name]} · {BRAND_PALETTE.dark[name]}
                </span>
                <span className="text-xs text-muted-foreground">{use}</span>
              </li>
            ))}
          </ul>
        </Specimen>

        <Specimen as="h2" title="Accent of the app">
          <ul className="grid grid-cols-2 gap-4 md:grid-cols-4">
            {ACCENT.map(({ name, use }) => (
              <li key={name} className="grid content-start gap-1.5">
                <div
                  className="h-12 rounded-md border border-border"
                  style={{ backgroundColor: `var(--${name})` }}
                />
                <span className="font-mono text-xs">{name}</span>
                <span className="text-xs text-muted-foreground">{use}</span>
              </li>
            ))}
          </ul>
        </Specimen>

        <Specimen as="h2" title="Empty list">
          <EmptyState
            brand
            title="No sessions yet"
            description="A session is a conversation with an agent on its own machine."
          />
        </Specimen>

        <Specimen as="h2" title="Rules">
          <ul className="grid max-w-2xl list-disc gap-1.5 pl-5 text-sm">
            {RULES.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </Specimen>
      </div>
    </>
  );
}
