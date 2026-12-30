import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { z } from 'zod';

const html = readFileSync('apps/web/index.html', 'utf8');
const inPublic = (address: string) => `apps/web/public${address}`;

/** Width and height, which every PNG file has at the same place. */
function pngSize(path: string): string {
  const file = readFileSync(path);
  expect(file.toString('latin1', 1, 4)).toBe('PNG');
  return `${String(file.readUInt32BE(16))}x${String(file.readUInt32BE(20))}`;
}

const Manifest = z.object({
  name: z.literal('Yoke Plane'),
  short_name: z.string(),
  start_url: z.literal('/'),
  display: z.literal('standalone'),
  background_color: z.string().regex(/^#[0-9a-f]{6}$/),
  theme_color: z.string().regex(/^#[0-9a-f]{6}$/),
  icons: z.array(
    z.object({
      src: z.string().startsWith('/'),
      sizes: z.string(),
      type: z.enum(['image/png', 'image/svg+xml']),
      purpose: z.literal('maskable').optional(),
    }),
  ),
});

it('index.html refers to files that exist', () => {
  const addresses = [...html.matchAll(/(?:href|content)="(\/[^"]+)"/g)].map(([, address = '']) => address);
  expect(addresses).toEqual(
    expect.arrayContaining([
      '/favicon.ico',
      '/favicon.svg',
      '/apple-touch-icon.png',
      '/manifest.json',
      '/social-banner.png',
    ]),
  );
  expect(addresses.filter((address) => !existsSync(inPublic(address)))).toEqual([]);
  expect(pngSize(inPublic('/apple-touch-icon.png'))).toBe('180x180');
  expect(pngSize(inPublic('/social-banner.png'))).toBe('1200x600');
});

it('the manifest is valid, and its icons have the sizes it says', () => {
  const { icons } = Manifest.parse(JSON.parse(readFileSync(inPublic('/manifest.json'), 'utf8')));
  for (const { src, sizes, type } of icons) {
    if (type === 'image/png') expect(pngSize(inPublic(src))).toBe(sizes);
    else expect(existsSync(inPublic(src))).toBe(true);
  }
  // What browsers want before they offer to install the app.
  expect(icons.map(({ sizes }) => sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
  expect(icons.some(({ purpose }) => purpose === 'maskable')).toBe(true);
});

it('shows the symbol before the app has loaded, and React replaces it', () => {
  const root = /<div id="root">([\s\S]*)<\/div>\s*<script type="module"/.exec(html)?.[1];
  expect(root).toContain('id="boot"');
  expect(root).toContain('aria-label="Loading Yoke Plane"');
  expect(root).toContain('prefers-reduced-motion: no-preference');
});

it('every file made from the logo is up to date', () => {
  // Throws with the names of the files when one is not.
  execFileSync('node', ['scripts/brand/generate.mjs', '--check'], { stdio: 'pipe' });
});
