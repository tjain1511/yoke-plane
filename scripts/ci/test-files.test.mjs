// Every test runs somewhere, and what does not run in CI is named here.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, matchesGlob } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const ROOT = join(import.meta.dirname, '../..');

/** Configs that a job of CI runs, each with a check of scripts/ci/run.sh, and those that a person starts. */
const IN_CI = {
  'vitest.config.ts': 'unit',
  'vitest.integration.config.ts': 'integration',
  'vitest.clis.config.ts': 'clis',
  'e2e/vitest.config.ts': 'e2e',
};
const BY_HAND = ['vitest.live.config.ts', 'e2e/vitest.harness.config.ts', 'e2e/vitest.hosted.config.ts'];
/** They need an account, a login or money, so they never run in CI. docs/development/testing.md says how. */
const NEEDS_ACCOUNT = [
  'packages/compute-adapters/src/{daytona,ec2,railway}/*.live.test.ts',
  'packages/harness-adapters/src/harnesses.live.test.ts',
  'e2e/src/harness/*.live.ts',
  'e2e/src/hosted/*.live.ts',
];

const SKIP = new Set(['node_modules', 'dist', '.git', '.claude', '.pnpm-store', 'migrations']);
function* walk(folder = '') {
  for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP.has(entry.name)) yield* walk(path);
    } else yield path;
  }
}
const files = [...walk()];
const read = (path) => readFileSync(join(ROOT, path), 'utf8');

/** By its name, or because it declares tests whatever it is called. */
const DECLARES = /^import (?:type )?\{[^}]*\b(?:it|test|describe)\b[^}]*\} from '(?:vitest|node:test)'/m;
const isTest = (path) =>
  /\.(test|spec|e2e|live)\.[cm]?[jt]sx?$/.test(path) ||
  (/\.[cm]?[jt]sx?$/.test(path) && DECLARES.test(read(path)));
const tests = files.filter(isTest);

// The configs are read without the packages, which are not installed where the plan is made.
registerHooks({
  resolve: (name, context, next) =>
    name === 'vitest/config'
      ? {
          url: `data:text/javascript,${encodeURIComponent(
            "export const defineConfig = (c) => c; export const configDefaults = { exclude: ['**/node_modules/**', '**/.git/**'] };",
          )}`,
          shortCircuit: true,
        }
      : next(name, context),
});
async function matcher(config) {
  const { default: loaded } = await import(pathToFileURL(join(ROOT, config)).href);
  const folder = config.includes('/') ? config.slice(0, config.lastIndexOf('/') + 1) : '';
  const projects = (loaded.test.projects ?? [loaded]).map((project) => project.test);
  return (path) =>
    path.startsWith(folder) &&
    projects.some(({ include, exclude = [] }) => {
      const matches = (glob) => matchesGlob(path.slice(folder.length), glob);
      return include.some(matches) && !exclude.some(matches);
    });
}
const matchers = async (configs) => Promise.all(configs.map(matcher));

test('every config of Vitest is known', () => {
  const found = files.filter((path) => /(^|\/)vitest[^/]*\.config\.ts$/.test(path));
  assert.deepEqual(found.sort(), [...Object.keys(IN_CI), ...BY_HAND].sort());
  const script = read('scripts/ci/run.sh');
  for (const check of Object.values(IN_CI))
    assert.match(script, new RegExp(`(^|[ |])${check}( \\||\\))`, 'm'));
});

test('every test runs in CI, or needs an account and runs by hand', async () => {
  const inCi = await matchers(Object.keys(IN_CI));
  const byHand = await matchers(BY_HAND);
  const vitest = tests.filter((path) => !/^scripts\/ci\/[\w-]+\.test\.mjs$/.test(path));
  assert.ok(vitest.length > 300, `found only ${vitest.length} files with tests`);
  for (const path of vitest) {
    const times = inCi.filter((matches) => matches(path)).length;
    const account = NEEDS_ACCOUNT.some((glob) => matchesGlob(path, glob));
    if (account) {
      assert.equal(times, 0, `${path} needs an account and must not run in CI`);
      assert.ok(
        byHand.some((matches) => matches(path)),
        `${path} is matched by no config`,
      );
    } else assert.equal(times, 1, `${path} is matched by ${times} configs of CI instead of one`);
  }
});

test('every shell test is run by a script of CI', () => {
  const callers = read('e2e/hosted.sh');
  for (const path of files.filter((name) => name.endsWith('.test.sh')))
    assert.ok(callers.includes(path), path);
});

test('no test is run alone, and none a second time until it passes', () => {
  const ALONE = /\b(?:it|test|describe|suite|bench)(?:\.\w+)*\.only\b|\b(?:fit|fdescribe)\(|\bonly: true\b/;
  const RETRY = /\bretry:\s*[\w{]|\brepeats:\s*\w/;
  const configs = files.filter((path) => /(^|\/)vitest[^/]*\.config\.ts$/.test(path));
  for (const path of [...tests, ...configs]) {
    // This one has the words in it.
    if (path === 'scripts/ci/test-files.test.mjs') continue;
    read(path)
      .split('\n')
      .forEach((line, index) => {
        const where = `${path}:${index + 1}`;
        assert.ok(!ALONE.test(line), `${where} keeps all other tests from running: ${line.trim()}`);
        assert.ok(!RETRY.test(line), `${where} hides a flaky test; find its cause: ${line.trim()}`);
      });
  }
});
