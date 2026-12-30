import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '../../../..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const tokens = read('packages/ui/src/styles/tokens.css');

/** What the components and pages may not bring themselves: a duration, a curve or an animation. */
const OF_ITS_OWN =
  /(?<![\w-])(?:duration|delay)-(?!0\b)[\d[]|(?<![\w-])ease-(?:in|out|linear|\[)|(?<![\w-])animate-\[/;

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
    expect(users).toEqual(['glyphs.css', 'status-text.css']);
  });

  it.each(['packages/ui/src', 'apps/web/src'])('comes from the tokens everywhere in %s', (folder) => {
    const files = readdirSync(join(ROOT, folder), { recursive: true, encoding: 'utf8' }).filter(
      (file) => /\.tsx?$/.test(file) && !file.includes('.test.'),
    );
    expect(files.length).toBeGreaterThan(10);
    expect(files.filter((file) => OF_ITS_OWN.test(read(join(folder, file))))).toEqual([]);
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
