// Derives every SVG and the inline artwork of the brand from the owner's files in
// assets/brand/source. Nothing it writes is edited by hand. Runs in the development image:
//
//   node scripts/brand/generate.mjs            writes the files
//   node scripts/brand/generate.mjs --check    fails when one of them is not up to date
//
// scripts/brand/generate.sh runs it, and then rasterise.mjs for the PNG files.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { format, resolveConfig } from 'prettier';

/** Where the files are. Not always beside this script, see generate.sh. */
const ROOT = process.env.BRAND_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));
const TITLE = 'Yoke Plane';

const readText = (path) => readFileSync(join(ROOT, path), 'utf8');

/** A source file without its provenance metadata and with short numbers. The shapes stay the same. */
function readSource(name) {
  const svg = readText(`assets/brand/source/${name}.svg`)
    .replace(/<metadata>[\s\S]*?<\/metadata>/, '')
    .replace(/<title>[\s\S]*?<\/title>/, '');
  const [, viewBox, body] = /<svg[^>]*viewBox="([^"]+)"[^>]*>([\s\S]*)<\/svg>/.exec(svg) ?? [];
  if (!body) throw new Error(`${name}.svg does not look like the file this script was written for`);
  return {
    viewBox,
    body: body
      .replace(/<style>[\s\S]*?<\/style>/, '')
      .replace(/\s*><\/(path|rect|circle)>/g, '/>')
      .replace(/\d+\.\d+/g, (number) => String(Number(number)))
      .replace(/ transform="scale\(1\)"| scale\(1\)/g, ''),
  };
}

const symbol = readSource('symbol');
const running = readSource('symbol-running');
const compact = readSource('favicon');
const oneColour = readSource('symbol-one-color');
const logo = readSource('logo');
const logoDark = readSource('logo-dark');
const appIcon = readSource('app-icon');

const colourAt = (body, pattern) => {
  const colour = pattern.exec(body)?.[1];
  if (!colour) throw new Error(`no colour found for ${String(pattern)}`);
  return colour;
};
const paletteOf = ({ body }) => {
  const tiles = [...body.matchAll(/<rect x="-31"[^>]*fill="(#\w+)"/g)].map(([, colour]) => colour);
  return {
    ink: colourAt(body, /<path[^>]*stroke="(#\w+)" stroke-width="28"/),
    orange: tiles[0],
    blue: tiles[1],
    glyph: colourAt(body, /<path d="M-9 -13[^>]*stroke="(#\w+)"/),
  };
};
const pulses = [...running.body.matchAll(/<path[^>]*stroke="(#\w+)"[^>]*class="run/g)].map(
  ([, colour]) => colour,
);
const dark = paletteOf(logoDark);
const PALETTE = {
  light: { ...paletteOf(logo), pulseOrange: pulses[0], pulseBlue: pulses[1] },
  // The source has a running symbol for light pages only. On light stems its pale pulses would not
  // show, so the pulses take the colours of the tiles.
  dark: { ...dark, pulseOrange: dark.orange, pulseBlue: dark.blue },
};

const sameShapes = (a, b) => a.replace(/#\w{6}/g, '') === b.replace(/#\w{6}/g, '');
if (!sameShapes(logo.body, logoDark.body)) throw new Error('the two logos differ in more than colours');

/** Colours become the custom properties of packages/ui, which change with the theme. */
const themed = (body) =>
  Object.entries({
    [PALETTE.light.ink]: '--brand-ink',
    [PALETTE.light.orange]: '--brand-orange',
    [PALETTE.light.blue]: '--brand-blue',
    [PALETTE.light.glyph]: '--brand-glyph',
    [PALETTE.light.pulseOrange]: '--brand-pulse-orange',
    [PALETTE.light.pulseBlue]: '--brand-pulse-blue',
  }).reduce((text, [colour, name]) => text.replaceAll(`"${colour}"`, `"var(${name})"`), body);

/**
 * The moving parts of the running symbol, named for styles/brand.css. Under each tile lies one in the
 * colour of the stems: an unlit tile, which shows while a machine starts.
 */
const animated = (body) =>
  themed(body)
    .replaceAll('class="run r2"', 'class="brand-pulse brand-pulse-second"')
    .replaceAll('class="run"', 'class="brand-pulse"')
    .replaceAll('class="cur"', 'class="brand-cursor"')
    .replace(
      /<g transform="translate\((\d+) 45\)">(<rect[^>]*)fill="[^"]+"\/>/g,
      (tile, x, rect) =>
        `<g transform="translate(${x} 45)">${rect}fill="var(--brand-ink)"/></g>` +
        tile.replace('<g ', `<g class="brand-tile${x === '180' ? ' brand-tile-second' : ''}" `),
    );

/** The small drawing with the pulses of the running symbol, wider and longer so that they show at that size. */
const compactPulses = [...running.body.matchAll(/<path[^>]*class="run[^>]*>/g)]
  .map(([path]) => path.replace('stroke-width="10"', 'stroke-width="20"'))
  .join('');
const compactRunning = animated(compact.body.replace('<rect', `${compactPulses}<rect`))
  .replaceAll('class="brand-pulse', 'class="brand-pulse-small brand-pulse')
  .replace(
    /<rect x="(28|146)"([^>]*)fill="([^"]+)"\/>/g,
    (_tile, x, rest, colour) =>
      `<rect x="${x}"${rest}fill="var(--brand-ink)"/>` +
      `<rect class="brand-tile${x === '146' ? ' brand-tile-second' : ''}" x="${x}"${rest}fill="${colour}"/>`,
  );

/** The logo without the empty border of the file: what is around it is the job of the page. */
const LOGO_VIEW_BOX = '0 0 815 192';

const document = (viewBox, body, style = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><title>${TITLE}</title>` +
  `${style && `<style>${style}</style>`}${body}</svg>\n`;

/** One file for light and dark: shapes in the light colours, which a media query replaces. */
function adaptive(viewBox, body) {
  const { light } = PALETTE;
  const marked = body
    .replaceAll(`fill="${light.ink}"`, `class="ink-fill" fill="${light.ink}"`)
    .replaceAll(`stroke="${light.ink}"`, `class="ink-line" stroke="${light.ink}"`)
    .replaceAll(`fill="${light.blue}"`, `class="blue" fill="${light.blue}"`);
  const style =
    `@media (prefers-color-scheme:dark){.ink-fill{fill:${dark.ink}}` +
    `.ink-line{stroke:${dark.ink}}.blue{fill:${dark.blue}}}`;
  return document(viewBox, marked, style);
}

const darkened = (body) =>
  body.replaceAll(PALETTE.light.ink, dark.ink).replaceAll(PALETTE.light.blue, dark.blue);

const jsx = (body) =>
  body
    .replace(/ ([a-z]+)-([a-z])([a-z]+)="/g, (_match, a, b, c) => ` ${a}${b.toUpperCase()}${c}="`)
    .replaceAll('class="', 'className="');

const component = (name, what, viewBox, body) => `
/** ${what} */
export const ${name} = {
  viewBox: '${viewBox}',
  shapes: (<>${jsx(body)}</>),
};
`;

const artwork = `// Made by scripts/brand/generate.mjs from assets/brand/source. Do not edit.
${component('SYMBOL', 'The symbol.', symbol.viewBox, themed(symbol.body))}
${component('SYMBOL_COMPACT', 'The symbol drawn for small sizes: thicker stems, no signs on the tiles.', compact.viewBox, themed(compact.body))}
${component('SYMBOL_ONE_COLOUR', 'The symbol as one shape in the colour of the text.', oneColour.viewBox, oneColour.body.replaceAll(PALETTE.light.ink, 'currentColor'))}
${component('SYMBOL_RUNNING', 'The symbol with the parts that styles/brand.css moves.', running.viewBox, animated(running.body))}
${component('SYMBOL_COMPACT_RUNNING', 'The same for small sizes.', compact.viewBox, compactRunning)}
${component('LOGO', 'Symbol and wordmark, without the empty border of the file.', LOGO_VIEW_BOX, themed(logo.body))}
/** The colours in the files, for light and for dark pages. */
export const BRAND_PALETTE = ${JSON.stringify(PALETTE)} as const;
`;

/** What index.html shows until the app has loaded: the drawing and the styles of BrandSpinner. */
function bootScreen() {
  const variables = ({ ink, orange, blue, glyph, pulseOrange, pulseBlue }) =>
    `--brand-ink:${ink};--brand-orange:${orange};--brand-blue:${blue};--brand-glyph:${glyph};` +
    `--brand-pulse-orange:${pulseOrange};--brand-pulse-blue:${pulseBlue}`;
  const css = readText('packages/ui/src/styles/brand.css').replace(/\/\*[\s\S]*?\*\//g, '');
  return `<style>
      body{margin:0}
      #boot{display:flex;align-items:center;justify-content:center;min-height:100dvh;background:#fcfcfc;${variables(PALETTE.light)}}
      [data-theme='dark'] #boot{background:#0c0c0c;${variables(PALETTE.dark)}}
      #boot svg{width:3rem;height:3rem}
      ${css}
    </style>
    <div id="boot" role="status" aria-label="Loading ${TITLE}">
      <svg aria-hidden="true" class="brand-running" viewBox="${running.viewBox}">${animated(running.body)}</svg>
    </div>
    <script>
      // The same moment of the loop as in BrandSpinner, which takes the place of this one.
      (document.getElementById('boot').getAnimations?.({ subtree: true }) ?? []).forEach(function (animation) {
        animation.startTime = 0;
      });
    </script>`;
}

const START = '<!-- brand:start, made by scripts/brand/generate.mjs -->';
const END = '<!-- brand:end -->';
function indexHtml() {
  const html = readText('apps/web/index.html');
  const [before, rest] = [html.slice(0, html.indexOf(START)), html.slice(html.indexOf(END))];
  if (!html.includes(START) || !html.includes(END)) throw new Error('index.html has no place for the brand');
  return `${before}${START}${bootScreen()}${rest}`;
}

const OUTPUTS = {
  'assets/brand/logo.svg': document(logo.viewBox, logo.body),
  'assets/brand/logo-dark.svg': document(logoDark.viewBox, logoDark.body),
  'assets/brand/symbol.svg': document(symbol.viewBox, symbol.body),
  'assets/brand/symbol-dark.svg': document(symbol.viewBox, darkened(symbol.body)),
  'assets/brand/symbol-one-color.svg': document(
    oneColour.viewBox,
    oneColour.body.replaceAll(PALETTE.light.ink, 'currentColor'),
  ),
  'assets/brand/app-icon.svg': document(appIcon.viewBox, appIcon.body),
  // iOS and Android cut their own corners; Android may cut as far as a circle of 80%.
  'assets/brand/app-icon-square.svg': document(appIcon.viewBox, appIcon.body.replace(' rx="76"', '')),
  'assets/brand/app-icon-maskable.svg': document(
    appIcon.viewBox,
    appIcon.body
      .replace(' rx="76"', '')
      .replace('<g ', '<g transform="translate(170 170) scale(.9) translate(-170 -170)"><g ')
      .concat('</g>'),
  ),
  'apps/web/public/favicon.svg': adaptive(compact.viewBox, compact.body),
  'deploy/dex/theme/logo.svg': adaptive(LOGO_VIEW_BOX, logo.body),
  'packages/ui/src/brand/artwork.tsx': artwork,
  'apps/web/index.html': indexHtml(),
};

const stale = [];
for (const [path, content] of Object.entries(OUTPUTS)) {
  const file = join(ROOT, path);
  const text = /\.(tsx|html)$/.test(path)
    ? await format(content, { ...(await resolveConfig(file)), filepath: file })
    : content;
  if (existsSync(file) && readFileSync(file, 'utf8') === text) continue;
  stale.push(path);
  if (process.argv.includes('--check')) continue;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

if (process.argv.includes('--check')) {
  if (stale.length > 0) {
    console.error(`Not up to date, run scripts/brand/generate.sh:\n${stale.join('\n')}`);
    process.exitCode = 1;
  }
} else {
  console.log(stale.length === 0 ? 'Everything was up to date' : `Wrote ${stale.join(', ')}`);
}
