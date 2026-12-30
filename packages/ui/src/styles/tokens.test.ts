import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BROWSER_COLOURS } from '../theme/theme.tsx';

type Rgb = [number, number, number];

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

/** The colour tokens declared in the block of one selector. */
function colours(selector: string): Record<string, Rgb> {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf('\n}', start));
  const matches = block.matchAll(/--([\w-]+): oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/g);
  return Object.fromEntries(
    [...matches].map(([, name = '', l, c, h]) => [name, oklchToSrgb(Number(l), Number(c), Number(h))]),
  );
}

/** Björn Ottosson's OKLab conversion, clipped to the sRGB gamut as a browser does. */
function oklchToSrgb(lightness: number, chroma: number, hue: number): Rgb {
  const a = chroma * Math.cos((hue * Math.PI) / 180);
  const b = chroma * Math.sin((hue * Math.PI) / 180);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear: Rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return linear.map((value) => {
    const clipped = Math.min(1, Math.max(0, value));
    return clipped <= 0.0031308 ? 12.92 * clipped : 1.055 * clipped ** (1 / 2.4) - 0.055;
  }) as Rgb;
}

function luminance(colour: Rgb): number {
  const [r, g, b] = colour.map((value) =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
  ) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const tint = (colour: Rgb, base: Rgb, alpha: number) =>
  colour.map((value, index) => value * alpha + (base[index] ?? 0) * (1 - alpha)) as Rgb;

it('computes known contrast ratios', () => {
  const white = oklchToSrgb(1, 0, 0);
  expect(contrast(white, oklchToSrgb(0, 0, 0))).toBeCloseTo(21, 1);
  // #767676, the lightest grey that passes AA on white, has an OKLCH lightness of 0.5659.
  expect(contrast(white, oklchToSrgb(0.5659, 0, 0))).toBeCloseTo(4.54, 1);
});

describe.each([
  ['light', ':root'],
  ['dark', "[data-theme='dark']"],
] as const)('%s theme', (theme, selector) => {
  const tokens = colours(selector);
  const get = (name: string): Rgb => {
    const colour = tokens[name];
    if (!colour) throw new Error(`--${name} is not an opaque oklch() colour in ${selector}`);
    return colour;
  };

  it.each([
    ['foreground', 'background'],
    ['terminal-magenta', 'background'],
    ['terminal-cyan', 'background'],
    ['terminal-bright-red', 'background'],
    ['terminal-bright-green', 'background'],
    ['terminal-bright-yellow', 'background'],
    ['terminal-bright-blue', 'background'],
    ['terminal-bright-magenta', 'background'],
    ['terminal-bright-cyan', 'background'],
    ['foreground', 'terminal-match'],
    ['foreground', 'terminal-match-shown'],
    ['card-foreground', 'card'],
    ['popover-foreground', 'popover'],
    ['primary-foreground', 'primary'],
    ['secondary-foreground', 'secondary'],
    ['accent-foreground', 'accent'],
    ['foreground', 'muted'],
    ['muted-foreground', 'background'],
    ['muted-foreground', 'card'],
    ['muted-foreground', 'popover'],
    ['muted-foreground', 'muted'],
    ['muted-foreground', 'accent'],
    ['destructive-foreground', 'destructive'],
    ['success-foreground', 'success'],
    ['warning-foreground', 'warning'],
    ['info-foreground', 'info'],
    ['brand-foreground', 'brand'],
    ['foreground', 'brand-muted'],
    ['foreground', 'brand-subtle'],
    ['muted-foreground', 'brand-subtle'],
    ['brand-strong', 'brand-subtle'],
  ])('%s on %s meets AA for text', (text, background) => {
    expect(contrast(get(text), get(background))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['info', 'success', 'warning', 'destructive', 'brand', 'brand-strong'])(
    '%s text meets AA on pages and tints',
    (name) => {
      for (const base of ['background', 'card', 'popover', 'muted']) {
        expect(contrast(get(name), get(base))).toBeGreaterThanOrEqual(4.5);
      }
      for (const base of ['background', 'card', 'popover']) {
        expect(contrast(get(name), tint(get(name), get(base), 0.1))).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it('the bars of the browser have the colour of the page', () => {
    const hex = get('background').map((value) =>
      Math.round(value * 255)
        .toString(16)
        .padStart(2, '0'),
    );
    expect(BROWSER_COLOURS[theme]).toBe(`#${hex.join('')}`);
  });

  it('uses the accent for the focus ring', () => {
    expect(get('ring')).toEqual(get('brand'));
  });

  it('shows the accent on what is selected', () => {
    expect(contrast(get('brand'), get('accent'))).toBeGreaterThanOrEqual(3);
  });

  it.each(['input', 'ring'])('%s is visible against every surface', (name) => {
    for (const base of ['background', 'card', 'popover']) {
      expect(contrast(get(name), get(base))).toBeGreaterThanOrEqual(3);
    }
  });
});
