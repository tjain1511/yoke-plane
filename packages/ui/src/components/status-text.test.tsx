import { readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axeViolations } from '../testing/index.ts';
import { StatusText } from './status-text.tsx';

const css = readFileSync('packages/ui/src/styles/status-text.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const motionStart = css.indexOf('@media (prefers-reduced-motion: no-preference) {');
const motionEnd = css.indexOf('\n}', motionStart);
const moving = css.slice(motionStart, motionEnd);
const still = css.slice(0, motionStart);
const keyframes = css.slice(motionEnd + 2);
const light = (container: Element) => container.querySelector('.status-text-light');

describe('StatusText', () => {
  it('has its words once, whole, and hides the light from screen readers', async () => {
    const { container } = render(
      <p role="status">
        <StatusText>Waiting for the machine</StatusText>
      </p>,
    );
    expect(screen.getByRole('status').textContent).toBe('Waiting for the machine');
    expect(screen.getAllByText('Waiting for the machine')).toHaveLength(1);
    expect(light(container)).toHaveAttribute('aria-hidden', 'true');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('lights the words that it shows', () => {
    const { container, rerender } = render(<StatusText>Queued</StatusText>);
    const lit = () => container.querySelector('.status-text-window')?.getAttribute('data-text');
    expect(lit()).toBe('Queued');
    rerender(<StatusText>Working</StatusText>);
    expect(lit()).toBe('Working');
  });

  it('moves only what needs no layout and no paint, at the pace of the token', () => {
    const properties = [...keyframes.matchAll(/^\s+([\w-]+):/gm)].map(([, property]) => property);
    expect(new Set(properties)).toEqual(new Set(['transform']));
    const animations = [...moving.matchAll(/animation: (.*);/g)].map(([, value]) => value);
    expect(animations).toEqual([
      'status-text-window var(--loop-ambient) linear infinite',
      'status-text-words var(--loop-ambient) linear infinite',
    ]);
    expect(css).not.toMatch(/will-change|filter|background/);
  });

  it('keeps the words where they are: the copy goes back as far as the window goes', () => {
    const [window, words] = ['status-text-window', 'status-text-words'].map((name) => {
      const [, body = ''] = keyframes.split(`@keyframes ${name} {`);
      return [
        ...(body.split('\n}')[0] ?? '').matchAll(/([\d%,\s]+)\{\s*transform: translateX\((-?\d+)%\)/g),
      ].map(([, at = '', x]) => ({ at: at.replace(/\s/g, ''), x: Number(x) }));
    });
    expect(window).toHaveLength(2);
    expect(words).toEqual(window?.map(({ at, x }) => ({ at, x: -x })));
  });

  it('is plain text for people who asked for less motion', () => {
    expect(motionStart).toBeGreaterThan(0);
    expect(still + keyframes).not.toMatch(/animation/);
    expect(still).toMatch(/\.status-text-light \{[^}]*display: none;/);
    expect(moving).toMatch(/\.status-text-light \{[^}]*display: block;/);
  });
});
