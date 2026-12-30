import type { ReactNode } from 'react';
import { cn } from '../lib/cn.ts';

/** The small computer, as it is now. */
export type MachineGlyphState = 'starting' | 'awake' | 'asleep' | 'stopping' | 'off' | 'broken';
/** The small computer, while something goes on in the session that it belongs to. */
export type SessionGlyphState = 'busy' | 'asking' | 'waiting' | 'tending';
export type StatusGlyphState =
  MachineGlyphState | SessionGlyphState | 'queued' | 'tool' | 'working' | 'cloning';

export interface StatusGlyphProps {
  /**
   * Of a machine: `starting`: on its way, or wakes up. `awake`: runs. `asleep`: paused. `stopping`: is
   * being paused or shut down. `off`: shut down, or not there. `broken`: failed.
   * Of a machine with its agent: `busy`: the agent works. `asking`: it waits for an approval. `waiting`: a
   * message waits. `tending`: background tasks run.
   * Of the agent: `queued`: a message waits for its turn. `tool`: a tool is called. `working`: it works.
   * Of its files: `cloning`: a repository, or something else that is large, arrives on the machine.
   */
  state: StatusGlyphState;
  /** `sm`: 16 pixels, `md`: 20 pixels. */
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * A layer is a whole `svg` and not a part of one, because that is what every browser can hand to the
 * compositor. So a moving layer is painted once.
 */
function Layer({ className, viewBox = '0 0 20 20', children }: LayerProps) {
  return (
    <svg
      viewBox={viewBox}
      className={cn('glyph-layer', className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}
interface LayerProps {
  className?: string;
  viewBox?: string;
  children: ReactNode;
}

/** A small computer that opens its eyes. */
const starting = (
  <>
    <span className="glyph-layer glyph-hop">
      <Layer>
        <rect x="2.5" y="3.5" width="15" height="10.5" rx="3" />
      </Layer>
      <Layer className="glyph-eyes">
        <path d="M7.4 7.6v2.3M12.6 7.6v2.3" stroke="var(--brand)" strokeWidth="2" />
      </Layer>
    </span>
    <Layer>
      <path d="M6.75 17.2h6.5" />
    </Layer>
  </>
);

const stand = <path d="M6.75 17.2h6.5" />;
/** The case with its upper right corner open, for the sign that is there. */
const openCase = <path d="M11 3.5H5.5a3 3 0 0 0-3 3V11a3 3 0 0 0 3 3h9a3 3 0 0 0 3-3V9.6" />;

/** The computer smiles, its screen is lit, and now and then it blinks. */
const awake = (
  <>
    <Layer>
      <rect x="2.5" y="3.5" width="15" height="10.5" rx="3" fill="currentColor" fillOpacity="0.16" />
      <path d="M8 11.2q2 1.5 4 0" strokeWidth="1.4" />
      {stand}
    </Layer>
    <Layer className="glyph-blink">
      <path d="M7.2 6.9v1.7M12.8 6.9v1.7" strokeWidth="2" />
    </Layer>
  </>
);

/** Its eyes are closed, and a "z" rises from it. */
const asleep = (
  <>
    <Layer>
      {openCase}
      <path d="M5.4 8.8q1.35 1.5 2.7 0M10.4 8.8q1.35 1.5 2.7 0" strokeWidth="1.5" />
      {stand}
    </Layer>
    <Layer className="glyph-doze">
      <path d="M14 1.6h4.2l-4.2 5h4.2" strokeWidth="1.5" />
    </Layer>
  </>
);

/** Its eyelids are heavy, and fall. */
const stopping = (
  <>
    <Layer>
      <rect x="2.5" y="3.5" width="15" height="10.5" rx="3" />
      {stand}
    </Layer>
    <Layer className="glyph-lids">
      <path d="M5.4 8h3.4M11.2 8h3.4" strokeWidth="1.5" />
      <path d="M7.1 8.6v1.5M12.9 8.6v1.5" strokeWidth="2" />
    </Layer>
  </>
);

/** Nobody is in, and the screen is dark in both themes. */
const off = (
  <Layer>
    <rect x="2.5" y="3.5" width="15" height="10.5" rx="3" fill="var(--overlay)" />
    {stand}
  </Layer>
);

/** It is sorry, and has an exclamation mark. Nothing goes on, so nothing moves. */
const broken = (
  <Layer>
    {openCase}
    <path d="M6.6 7.7v.6M11.4 7.7v.6" strokeWidth="2" />
    <path d="M7.2 11.6q1.8-1.7 3.6 0" strokeWidth="1.4" />
    <path d="M16.6 1.4v3.2M16.6 7.2v.1" strokeWidth="2" />
    {stand}
  </Layer>
);

/** It types, and its eyes are the two tiles of the brand, which light up in turn. */
const busy = (
  <>
    <Layer>
      <rect x="2.5" y="3.5" width="15" height="10.5" rx="3" fill="currentColor" fillOpacity="0.16" />
      <path d="M3.6 17.2h12.8" strokeDasharray="2.6 2.5" />
    </Layer>
    <Layer className="glyph-key glyph-key-left">
      <rect x="5.1" y="6.6" width="4.2" height="4.2" rx="1.1" fill="var(--brand-orange)" stroke="none" />
    </Layer>
    <Layer className="glyph-key glyph-key-right">
      <rect x="10.7" y="6.6" width="4.2" height="4.2" rx="1.1" fill="var(--brand-blue)" stroke="none" />
    </Layer>
  </>
);

/** The computer is awake, and has a sign in its open corner. */
const withSign = (sign: ReactNode) => (
  <>
    <Layer>
      {openCase}
      <path d="M6.9 11.2q1.8 1.4 3.6 0" strokeWidth="1.4" />
      {stand}
    </Layer>
    <Layer className="glyph-blink">
      <path d="M6.4 6.9v1.7M11 6.9v1.7" strokeWidth="2" />
    </Layer>
    <Layer>{sign}</Layer>
  </>
);

/** It raises a hand. */
const asking = withSign(
  <>
    <path d="M14 4.4V2.5M16.1 4V1.2M18.2 4.4V2.1" strokeWidth="1.6" />
    <path d="M13.2 4.2h5.8v1.7a2.9 2.9 0 0 1-5.8 0z" fill="currentColor" stroke="none" />
  </>,
);

/** It has a clock. */
const waiting = withSign(
  <>
    <circle cx="15.9" cy="4.2" r="3.2" strokeWidth="1.4" />
    <path d="M15.9 2.7v1.7l1.1.6" strokeWidth="1.2" />
  </>,
);

/** It has a wrench. */
const tending = withSign(
  <path
    transform="translate(11.9 .3) scale(.32)"
    d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"
    fill="currentColor"
    strokeWidth="2.4"
  />,
);

/** An hourglass that runs out and is turned over. */
const queued = (
  <span className="glyph-layer glyph-flip">
    <Layer>
      <path d="M5 2.4h10M5 17.6h10M6.3 2.4v2.4c0 2.9 3.7 3.2 3.7 5.2s-3.7 2.3-3.7 5.2v2.4M13.7 2.4v2.4c0 2.9-3.7 3.2-3.7 5.2s3.7 2.3 3.7 5.2v2.4" />
    </Layer>
    <Layer className="glyph-sand-above">
      <path d="M7.7 4.9h4.6c0 1.9-1.7 2.6-2.3 3.9-.6-1.3-2.3-2-2.3-3.9z" fill="currentColor" stroke="none" />
    </Layer>
    <Layer className="glyph-sand-below">
      <path
        d="M7.7 16.4h4.6v-1.3c0-1.9-1.7-2.6-2.3-3.9-.6 1.3-2.3 2-2.3 3.9z"
        fill="currentColor"
        stroke="none"
      />
    </Layer>
  </span>
);

/** A wrench that gives two turns, and a glint when it is tight. */
const tool = (
  <>
    <Layer viewBox="-2 -4 29 29" className="glyph-twist">
      <path
        d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"
        strokeWidth="2.3"
      />
    </Layer>
    <Layer viewBox="-2 -4 29 29" className="glyph-glint">
      <path d="M20 -2.4v1.6M23.4 .6l1.1-1.1M24.6 4h1.4" strokeWidth="1.9" />
    </Layer>
  </>
);

/** Tiles fall into the open top of the computer, one after the other. */
const cloning = (
  <>
    <Layer>
      <path d="M5.6 7.2h-.1a3 3 0 0 0-3 3V11a3 3 0 0 0 3 3h9a3 3 0 0 0 3-3v-.8a3 3 0 0 0-3-3h-.1" />
      {stand}
    </Layer>
    <Layer className="glyph-fall-first">
      <rect x="8" y="8" width="4" height="4" rx="1.1" fill="var(--brand-orange)" stroke="none" />
    </Layer>
    <Layer className="glyph-fall-second">
      <rect x="8" y="1.4" width="4" height="4" rx="1.1" fill="var(--brand-blue)" stroke="none" />
    </Layer>
  </>
);

const BRAND_BOX = '0 1 240 240';
/** The symbol for small sizes: a light goes up each stem in turn, and the tile at its end pops. */
const working = (
  <>
    <Layer viewBox={BRAND_BOX}>
      <g stroke="var(--brand-ink)" strokeWidth="32" strokeLinecap="butt">
        <path d="M120 187L120 165.6A28 28 0 0 0 111.8 145.8L67.62 101.62A26 26 0 0 1 60 83.23L60 60" />
        <path d="M120 187L120 165.6A28 28 0 0 1 128.2 145.8L172.38 101.62A26 26 0 0 0 180 83.23L180 60" />
      </g>
      <circle cx="120" cy="202" r="27" fill="var(--brand-ink)" stroke="none" />
    </Layer>
    <Layer viewBox={BRAND_BOX} className="glyph-light glyph-light-left">
      <circle cx="120" cy="202" r="18" fill="var(--brand-pulse-orange)" stroke="none" />
    </Layer>
    <Layer viewBox={BRAND_BOX} className="glyph-light glyph-light-right">
      <circle cx="120" cy="202" r="18" fill="var(--brand-pulse-blue)" stroke="none" />
    </Layer>
    <Layer viewBox={BRAND_BOX} className="glyph-tile glyph-tile-left">
      <rect x="28" y="13" width="66" height="66" rx="15" fill="var(--brand-orange)" stroke="none" />
    </Layer>
    <Layer viewBox={BRAND_BOX} className="glyph-tile glyph-tile-right">
      <rect x="146" y="13" width="66" height="66" rx="15" fill="var(--brand-blue)" stroke="none" />
    </Layer>
  </>
);

const DRAWINGS: Record<StatusGlyphState, ReactNode> = {
  starting,
  awake,
  asleep,
  stopping,
  off,
  broken,
  busy,
  asking,
  waiting,
  tending,
  queued,
  tool,
  working,
  cloning,
};
const SIZES = { sm: 'size-4', md: 'size-5' };

/**
 * A small moving picture of what is happening. Always decorative: put text beside it that says it.
 * It stands still for people who asked for less motion, see styles/glyphs.css.
 */
export function StatusGlyph({ state, size = 'sm', className }: StatusGlyphProps) {
  return (
    <span aria-hidden data-state={state} className={cn('glyph', SIZES[size], className)}>
      {DRAWINGS[state]}
    </span>
  );
}
