import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axeViolations } from '../testing/index.ts';
import { MachineStatus, SessionState } from '@yoke/contracts';
import { StatusGlyph, type StatusGlyphState } from './status-glyph.tsx';
import { MACHINE_STATUS_DISPLAY, StatusBadge, StatusDot } from './status.tsx';

const css = readFileSync('packages/ui/src/styles/glyphs.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const motionStart = css.indexOf('@media (prefers-reduced-motion: no-preference) {');
const motionEnd = css.indexOf('\n}', motionStart);
const moving = css.slice(motionStart, motionEnd);
const still = css.slice(0, motionStart);
const keyframes = css.slice(motionEnd + 2);

/** The classes that the styles move, for each state. A machine that is off or failed does nothing. */
const PARTS: Record<StatusGlyphState, string[]> = {
  starting: ['glyph-hop', 'glyph-eyes'],
  awake: ['glyph-blink'],
  asleep: ['glyph-doze'],
  stopping: ['glyph-lids'],
  off: [],
  broken: [],
  busy: ['glyph-key', 'glyph-key-right'],
  asking: ['glyph-blink'],
  waiting: ['glyph-blink'],
  tending: ['glyph-blink'],
  queued: ['glyph-flip', 'glyph-sand-above', 'glyph-sand-below'],
  tool: ['glyph-twist', 'glyph-glint'],
  working: ['glyph-light-left', 'glyph-light-right', 'glyph-tile'],
  cloning: ['glyph-fall-first', 'glyph-fall-second'],
};
const STATES = Object.keys(PARTS) as StatusGlyphState[];

describe('the machine of a session', () => {
  it.each([
    ['requested', 'starting', 'Requested'],
    ['provisioning', 'starting', 'Provisioning'],
    ['booting', 'starting', 'Starting'],
    ['running', 'awake', 'Running'],
    ['pausing', 'stopping', 'Pausing'],
    ['paused', 'asleep', 'Paused'],
    ['resuming', 'starting', 'Resuming'],
    ['destroying', 'stopping', 'Shutting down'],
    ['destroyed', 'off', 'Shut down'],
    ['failed', 'broken', 'Failed'],
  ] as const)('%s is drawn as %s, beside its words', async (status, glyph, label) => {
    for (const Status of [StatusBadge, StatusDot]) {
      const { container, unmount } = render(<Status kind="machine" status={status} />);
      expect(container).toHaveTextContent(new RegExp(`^${label}$`));
      expect(container.querySelector('.glyph')).toHaveAttribute('data-state', glyph);
      expect(container.querySelector('.glyph')).toHaveAttribute('aria-hidden', 'true');
      expect(await axeViolations(container)).toEqual([]);
      unmount();
    }
  });

  it('has a picture for every status, and every picture is used', () => {
    const used = MachineStatus.options.map((status) => MACHINE_STATUS_DISPLAY[status].glyph);
    expect(new Set(used)).toEqual(new Set(['starting', 'awake', 'asleep', 'stopping', 'off', 'broken']));
  });
});

describe('what a session does', () => {
  it('has a picture of its own for each state', async () => {
    const { container } = render(
      <>
        {SessionState.options.map((state) => (
          <StatusBadge key={state} kind="session" status={state} />
        ))}
        {MachineStatus.options.map((status) => (
          <StatusDot key={status} kind="machine" status={status} />
        ))}
      </>,
    );
    const pictures = [...container.querySelectorAll('[data-session-state]')];
    expect(new Set(pictures.map(({ innerHTML }) => innerHTML)).size).toBe(SessionState.options.length);
    for (const picture of pictures) expect(picture).toHaveAttribute('aria-hidden', 'true');
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe('StatusGlyph', () => {
  it.each(STATES)(
    '%s has the parts that the styles move, and leaves the words to the text',
    async (state) => {
      const { container } = render(
        <p role="status">
          <StatusGlyph state={state} />
          What is happening
        </p>,
      );
      expect(container.querySelector(`[data-state=${state}]`)).toHaveAttribute('aria-hidden', 'true');
      for (const part of PARTS[state]) {
        expect(container.querySelector(`.${part}`)).not.toBeNull();
        expect(moving).toMatch(new RegExp(`\\.${part}[ ,{]`));
      }
      expect(screen.getByRole('status')).toHaveTextContent(/^What is happening$/);
      expect(await axeViolations(container)).toEqual([]);
    },
  );

  it('draws something of its own for each state, in the colours of the theme', () => {
    const drawings = STATES.map((state) => {
      const { container, unmount } = render(<StatusGlyph state={state} />);
      const { innerHTML } = container;
      unmount();
      return innerHTML;
    });
    expect(new Set(drawings).size).toBe(STATES.length);
    for (const drawing of drawings) expect(drawing).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|oklch/i);
  });

  it('moves only what needs no layout and no paint, at the pace of the token', () => {
    const properties = [...keyframes.matchAll(/^\s+([\w-]+):/gm)].map(([, property]) => property);
    expect(properties.length).toBeGreaterThan(20);
    expect([...new Set(properties)].sort()).toEqual(['opacity', 'transform']);
    const animations = [...moving.matchAll(/animation: (.*);/g)].map(([, value = '']) => value);
    expect(animations.length).toBeGreaterThan(5);
    for (const value of animations) {
      expect(value).toMatch(
        /^glyph-[\w-]+ (?:var\(--loop-ambient\)|calc\(var\(--loop-ambient\) [*/] 2\)) (linear|var\(--easing-standard\)) infinite$/,
      );
    }
    expect(css).not.toMatch(/will-change|filter/);
  });

  it('stands still, and is all there, for people who asked for less motion', () => {
    expect(motionStart).toBeGreaterThan(0);
    expect(still + keyframes).not.toMatch(/animation/);
    // Only the lights in the stems are hidden: without them it is the plain symbol.
    const hidden = [...still.matchAll(/([^{}]+)\{[^}]*opacity: 0;/g)].map(([, selector = '']) =>
      selector.trim(),
    );
    expect(hidden).toEqual(['.glyph-light']);
    expect(still).not.toMatch(/transform:/);
  });
});
