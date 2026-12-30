// Bundles service entry points to dist/, keeping the layout under src/.
// Workspace packages are TypeScript source, so they are inlined; npm packages stay external, or are
// inlined too with --standalone, for a file that runs on a machine with nothing but Node.js.
// Usage, from a workspace directory: node ../../scripts/bundle.mjs [--standalone] src/main.ts [...]
import { rm } from 'node:fs/promises';
import { build } from 'esbuild';

const standalone = process.argv.includes('--standalone');
await rm('dist', { recursive: true, force: true });
await build({
  entryPoints: process.argv.slice(2).filter((argument) => argument !== '--standalone'),
  outdir: 'dist',
  outbase: 'src',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  logLevel: 'info',
  // CommonJS packages call `require`, which an ES module does not have.
  banner: standalone
    ? { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" }
    : {},
  plugins: [
    {
      name: 'external-npm-packages',
      setup({ onResolve }) {
        onResolve({ filter: /^[^./]/ }, ({ path, kind }) =>
          standalone || kind === 'entry-point' || path.startsWith('@yoke/')
            ? undefined
            : { path, external: true },
        );
      },
    },
  ],
});
