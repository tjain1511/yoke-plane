import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../../../..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const tokens = read('packages/ui/src/styles/tokens.css');

/** What the components and pages may not bring themselves: a duration, a curve or an animation. */
const MOTION_OF_ITS_OWN =
  /(?<![\w-])(?:duration|delay)-(?!0\b)[\d[]|(?<![\w-])ease-(?:in|out|linear|\[)|(?<![\w-])animate-\[|cubic-bezier\(|(?:transition|animation)(?:Duration|Delay|TimingFunction)?: ['"`][^'"`]*\d+m?s\b|\.animate\(/;
/** Nor a shadow, or a height that is not one of the four. */
const SHADOW_OF_ITS_OWN =
  /(?<![\w-])(?:drop-)?shadow-(?:\[|\(|2xs|xl|2xl|inner)|(?<![\w-])drop-shadow|boxShadow:|box-shadow:/;
/** The same in a stylesheet: only the tokens say how long, how, and how high. Loops name a curve of their own nowhere. */
const RAW_IN_STYLES =
  /(?:transition|animation)(?:-duration|-delay|-timing-function)?:[^;]*(?<![\w.-])(?!0m?s|0\.01ms)[\d.]+m?s\b|cubic-bezier\(|box-shadow:(?! (?:var\(--elevation-\d\)|none);)/;
/** The owner's symbol has the times of its own drawing. */
const DRAWINGS = ['brand.css'];

describe('motion', () => {
  it('has three durations, none of which keeps people waiting', () => {
    const durations = [...tokens.matchAll(/--duration-(\w+): (\d+)ms/g)].map(([, name, ms]) => [
      name,
      Number(ms),
    ]);
    expect(durations.map(([name]) => name)).toEqual(['fast', 'normal', 'slow']);
    for (const [, ms] of durations) expect(ms).toBeLessThanOrEqual(250);
  });

  it('has one more for a status that keeps moving, its picture and its words, which nobody waits for', () => {
    const loops = [...tokens.matchAll(/--loop-([\w-]+): (\d+)ms/g)].map(([, name, ms]) => [name, Number(ms)]);
    expect(loops).toEqual([['ambient', 2400]]);
    const users = readdirSync(join(ROOT, 'packages/ui/src/styles')).filter(
      (file) => file.endsWith('.css') && read(`packages/ui/src/styles/${file}`).includes('var(--loop-'),
    );
    // The line at the edge of the window and the shapes of what is on its way go on like the pictures.
    expect(users).toEqual(['feedback.css', 'glyphs.css', 'index.css', 'status-text.css']);
  });

  it.each(['packages/ui/src', 'apps/web/src'])('comes from the tokens everywhere in %s', (folder) => {
    const files = readdirSync(join(ROOT, folder), { recursive: true, encoding: 'utf8' }).filter(
      (file) => /\.tsx?$/.test(file) && !file.includes('.test.'),
    );
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter((file) => MOTION_OF_ITS_OWN.test(read(join(folder, file))))).toEqual([]);
  });

  it('has four curves, by what they are for', () => {
    const curves = [...tokens.matchAll(/--easing-(\w+):/g)].map(([, name]) => name);
    expect(curves).toEqual(['standard', 'enter', 'exit', 'spring']);
  });

  it('is never written out in a stylesheet', () => {
    const files = readdirSync(join(ROOT, 'packages/ui/src/styles')).filter(
      (file) => file.endsWith('.css') && !['tokens.css', ...DRAWINGS].includes(file),
    );
    expect(files).toContain('feedback.css');
    expect(files.filter((file) => RAW_IN_STYLES.test(read(`packages/ui/src/styles/${file}`)))).toEqual([]);
  });

  it('ends at once for people who asked for less of it', () => {
    const styles = read('packages/ui/src/styles/index.css');
    const reduced = styles.slice(styles.indexOf('@media (prefers-reduced-motion: reduce)'));
    for (const property of [
      'animation-duration',
      'animation-delay',
      'transition-duration',
      'transition-delay',
    ]) {
      expect(reduced).toContain(`${property}: 0`);
    }
  });
});

describe('depth', () => {
  it('has four heights, each with a shadow for light and one for dark', () => {
    const heights = [...tokens.matchAll(/--elevation-(\d):/g)].map(([, height]) => height);
    expect(heights).toEqual(['1', '2', '3', '4', '1', '2', '3', '4']);
  });

  it.each(['packages/ui/src', 'apps/web/src'])('comes from the tokens everywhere in %s', (folder) => {
    const files = readdirSync(join(ROOT, folder), { recursive: true, encoding: 'utf8' }).filter(
      (file) => /\.tsx?$/.test(file) && !file.includes('.test.'),
    );
    expect(files.filter((file) => SHADOW_OF_ITS_OWN.test(read(join(folder, file))))).toEqual([]);
  });
});

it.each([
  ['animate-[wiggle_1s]', MOTION_OF_ITS_OWN],
  ['duration-300', MOTION_OF_ITS_OWN],
  ["transition: 'opacity 300ms'", MOTION_OF_ITS_OWN],
  ['shadow-xl', SHADOW_OF_ITS_OWN],
  ['shadow-[0_1px_2px_red]', SHADOW_OF_ITS_OWN],
  ['  transition: opacity 0.3s ease;', RAW_IN_STYLES],
  ['  box-shadow: 0 1px 2px red;', RAW_IN_STYLES],
])('finds %s', (text, rule) => {
  expect(rule.test(text)).toBe(true);
});
