import { readFileSync } from 'node:fs';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { axeViolations, setSystemDark } from '../testing/index.ts';
import { ThemeProvider } from '../theme/theme.tsx';
import { BRAND_PALETTE } from './artwork.tsx';
import { BrandLogo, BrandMark, BrandSpinner, BrandWorking } from './brand.tsx';

const stylesheet = (name: string) => readFileSync(`packages/ui/src/styles/${name}`, 'utf8');
const VARIABLES = {
  ink: '--brand-ink',
  orange: '--brand-orange',
  blue: '--brand-blue',
  glyph: '--brand-glyph',
  pulseOrange: '--brand-pulse-orange',
  pulseBlue: '--brand-pulse-blue',
} as const;

describe('colours', () => {
  beforeEach(() => {
    const style = document.createElement('style');
    style.textContent = stylesheet('tokens.css');
    document.head.append(style);
    return () => {
      style.remove();
    };
  });

  const shown = () => {
    const style = getComputedStyle(document.documentElement);
    return Object.fromEntries(
      Object.entries(VARIABLES).map(([name, variable]) => [
        name,
        style.getPropertyValue(variable).trim().toUpperCase(),
      ]),
    );
  };

  it('are those of the light logo on light pages and of the dark logo on dark pages', () => {
    const { container } = render(
      <ThemeProvider>
        <BrandLogo />
      </ThemeProvider>,
    );
    expect(shown()).toEqual(BRAND_PALETTE.light);
    act(() => {
      setSystemDark(true);
    });
    expect(shown()).toEqual(BRAND_PALETTE.dark);
    // Nothing in the drawing has a colour of its own.
    expect(container.innerHTML).toContain('var(--brand-ink)');
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{6}/i);
  });

  it('can be those of one theme on any page', () => {
    render(<BrandLogo theme="dark" />);
    const logo = screen.getByRole('img', { name: 'Yoke Plane' });
    expect(logo.style.getPropertyValue('--brand-ink')).toBe(BRAND_PALETTE.dark.ink);
    expect(logo.style.getPropertyValue('--brand-blue')).toBe(BRAND_PALETTE.dark.blue);
  });

  it('are the colour of the text for the symbol in one colour', () => {
    const { container } = render(<BrandMark variant="mono" />);
    expect(container.innerHTML).toContain('currentColor');
    expect(container.innerHTML).not.toContain('--brand');
  });
});

describe('accessible names', () => {
  it('the logo has the name of the product, unless something around it has it', () => {
    const { rerender } = render(<BrandLogo />);
    expect(screen.getByRole('img', { name: 'Yoke Plane' })).toBeInTheDocument();
    rerender(<BrandLogo label={null} />);
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('the symbol is decorative until it gets a name', () => {
    const { rerender } = render(<BrandMark />);
    expect(screen.queryByRole('img')).toBeNull();
    rerender(<BrandMark label="Yoke Plane" />);
    expect(screen.getByRole('img', { name: 'Yoke Plane' })).toBeInTheDocument();
  });

  it('the spinner says what is loading', async () => {
    const { container } = render(<BrandSpinner label="Loading your account" />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading your account');
    expect(await axeViolations(container)).toEqual([]);
  });
});

it('small sizes use the simple drawing', () => {
  const { container, rerender } = render(<BrandMark size="sm" />);
  const small = container.innerHTML;
  rerender(<BrandMark size="md" />);
  // The sign on the left tile.
  expect(small).not.toContain('M-9 -13');
  expect(container.innerHTML).toContain('M-9 -13');
});

describe('the symbol at work', () => {
  it.each(['sm', 'xl'] as const)('has the parts that the styles move, in size %s', (size) => {
    const { container, rerender } = render(<BrandWorking size={size} />);
    expect(container.querySelectorAll('.brand-running .brand-pulse')).toHaveLength(2);
    expect(container.querySelectorAll('.brand-running .brand-tile')).toHaveLength(2);
    rerender(<BrandWorking size={size} phase="starting" />);
    expect(container.querySelector('.brand-running')).toBeNull();
    expect(container.querySelectorAll('.brand-starting .brand-tile')).toHaveLength(2);
  });

  it('stands still for people who asked for less motion', () => {
    const css = stylesheet('brand.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const start = css.indexOf('@media (prefers-reduced-motion: no-preference) {');
    const end = css.indexOf('\n}', start);
    expect(start).toBeGreaterThan(0);
    expect(css.slice(start, end)).toContain('animation:');
    expect(css.slice(0, start) + css.slice(end)).not.toMatch(/animation/);
    // What is left hides the pulses, so the plain symbol remains.
    expect(css.slice(0, start)).toMatch(
      /stroke-dasharray: var\(--pulse-length\) 100;\s*stroke-dashoffset: var\(--pulse-length\);/,
    );
  });
});
