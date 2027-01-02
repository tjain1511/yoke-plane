import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { MAX_FILES, plan, readMap, readWorkspaces, runners, WALK_PARTS } from './plan.mjs';

const ROOT = join(import.meta.dirname, '../..');
const workspaces = readWorkspaces();
const map = readMap();
const planFor = (paths, options = {}) =>
  plan({ changes: paths.map((path) => ({ status: 'M', path })), workspaces, map, ...options });
const running = ({ jobs }) =>
  Object.entries(jobs)
    .filter(([, { run }]) => run)
    .map(([name]) => name);

test('documents alone need no check', () => {
  const result = planFor(['docs/development/testing.md', 'README.md', 'docs/development/screenshots/a.png']);
  assert.equal(result.tier, 'affected');
  assert.deepEqual(running(result), []);
});

test('what everything depends on needs the full set', () => {
  for (const path of [
    'packages/contracts/src/session.ts',
    'packages/domain/src/turn.ts',
    'packages/db/migrations/0001_x.sql',
    'pnpm-lock.yaml',
    'apps/api/package.json',
    'apps/web/vite.config.ts',
    'apps/web/tsconfig.json',
    'compose.yaml',
    'deploy/compose/hosted.yaml',
    'deploy/containers/Containerfile.prod',
    'e2e/gallery/Containerfile',
    '.github/workflows/ci.yml',
    'scripts/ci/map.json',
    'vitest.config.ts',
    'e2e/run.sh',
  ]) {
    const result = planFor([path]);
    assert.equal(result.tier, 'full', path);
    assert.equal(running(result).length, 10);
  }
});

test('a test in the contracts is a targeted change', () => {
  assert.equal(planFor(['packages/contracts/src/contracts.test.ts']).tier, 'affected');
});

test('a wide change needs the full set', () => {
  const many = Array.from(
    { length: MAX_FILES + 1 },
    (_, index) => `apps/web/src/features/chat/file-${index}.ts`,
  );
  assert.equal(planFor(many).tier, 'full');
  assert.equal(planFor(many.slice(1)).tier, 'affected');
  const wide = ['apps/api', 'apps/worker', 'apps/gateway', 'packages/db'].map(
    (folder) => `${folder}/src/a.ts`,
  );
  assert.equal(planFor(wide).tier, 'full');
  assert.equal(planFor(wide.slice(1)).tier, 'affected');
  assert.equal(planFor(['apps/web/src/main.tsx'], { branches: 2 }).tier, 'full');
  assert.equal(planFor(['README.md'], { branches: 2 }).tier, 'affected');
});

test('either tier can be asked for', () => {
  assert.equal(planFor(['README.md'], { tier: 'full' }).tier, 'full');
  const result = planFor(['packages/contracts/src/session.ts'], { tier: 'affected' });
  assert.equal(result.tier, 'affected');
  assert.match(result.why.join(), /would be full/);
  const uses = workspaces.filter(({ name }) => name !== '@yoke/config');
  for (const { name } of uses) assert.ok(result.jobs.static.args.includes(name), name);
  const because = planFor(['README.md'], { tier: 'full', because: 'the base branch says so' });
  assert.deepEqual(because.why, ['the base branch says so']);
});

test('what decides about a change gets the full set, also when less was asked for', () => {
  for (const path of [
    'scripts/ci/plan.mjs',
    'scripts/ci/no-skips.mjs',
    '.github/actions/check/action.yml',
    'vitest.integration.config.ts',
    'e2e/vitest.config.ts',
    'e2e/hosted.sh',
  ]) {
    assert.equal(planFor([path], { tier: 'affected' }).tier, 'full', path);
  }
});

test('the programs of the vendors run for what they go through', () => {
  const runs = (path) => planFor([path]).jobs.clis.run;
  for (const path of [
    'packages/harness-adapters/src/codex/adapter.ts',
    'packages/harness-adapters/src/skills.live.test.ts',
    'apps/runtime/src/turn-runner.ts',
    'apps/sign-in/src/server.ts',
  ]) {
    assert.equal(runs(path), true, path);
  }
  assert.equal(runs('packages/harness-adapters/src/messages.test.ts'), false);
  assert.equal(runs('apps/worker/src/loop.ts'), false);
});

test('a component reaches the web app and its pages, and no service', () => {
  const file = 'packages/ui/src/components/status-text.tsx';
  const result = planFor([file]);
  assert.deepEqual(running(result), ['static', 'unit', 'build', 'demo', 'gallery']);
  assert.match(result.jobs.static.args, /--filter @yoke\/web .*typecheck/);
  assert.match(result.jobs.static.args, /--filter @yoke\/ui /);
  assert.equal(result.jobs.unit.args, `vitest related --run --passWithNoTests ${file}`);
});

test('a stylesheet and a file that is gone run all tests of their workspace', () => {
  assert.match(
    planFor(['packages/ui/src/styles/glyphs.css']).jobs.unit.args,
    /vitest run \S+ packages\/ui\/src\/$/,
  );
  const gone = { status: 'D', path: 'apps/web/src/features/chat/old.ts' };
  const { jobs } = plan({ changes: [gone], workspaces, map });
  assert.match(jobs.unit.args, /^vitest run \S+ apps\/web\/src\//);
  assert.doesNotMatch(jobs.static.args, /old\.ts/);
});

test('a page runs the pictures and steps of its feature only', () => {
  const { jobs } = planFor(['apps/web/src/features/connectors/connector-page.tsx']);
  assert.equal(jobs.demo.args, 'connector oauth');
  assert.equal(jobs.browser.args, 'connectors');
  assert.equal(jobs.integration.run, false);
  const unknown = planFor(['apps/web/src/features/made-up/page.tsx']).jobs;
  assert.deepEqual([unknown.demo.run, unknown.demo.args, unknown.browser.args], [true, '', '']);
});

test('the runtime reaches the api that imports it, and the tests that start it as a program', () => {
  const { jobs } = planFor(['apps/runtime/src/terminal.ts']);
  assert.match(jobs.static.args, /--filter @yoke\/api/);
  assert.match(jobs.integration.args, /worker\.integration/);
  assert.match(jobs.unit.args, /compute-adapters\/src\/local/);
  assert.equal(jobs.e2e.args, 'terminal');
});

test('the scripts of the hosted stack run its check', () => {
  assert.deepEqual(running(planFor(['deploy/hosted/install.sh'])), ['static', 'hosted']);
});

test('the name of a file cannot become a command', () => {
  const { jobs } = planFor(["packages/ui/src/a'; touch b.ts"]);
  assert.ok(jobs.unit.args.endsWith(` 'packages/ui/src/a'\\''; touch b.ts'`));
});

test('every check that runs has a runner, and no other', () => {
  for (const paths of [['pnpm-lock.yaml'], ['packages/harness-adapters/src/fake/index.ts'], ['README.md']]) {
    const result = planFor(paths);
    const checks = runners(result).flatMap(({ work }) => work.map(({ check }) => check));
    assert.deepEqual([...new Set(checks)].sort(), running(result).sort());
  }
});

test('the full set runs in parts, a selection in one piece', () => {
  const names = (paths) => runners(planFor(paths)).map(({ name }) => name);
  const full = names(['pnpm-lock.yaml']);
  assert.ok(full.length <= 13, 'other branches need runners too');
  assert.equal(new Set(full).size, full.length);
  assert.deepEqual(full.filter((name) => name.startsWith('demo')).length, 3);
  assert.ok(names(['apps/web/src/features/connectors/index.ts']).includes('browser'));
});

test('the parts of the walk-through are all of its steps', () => {
  const walk = readFileSync(join(ROOT, 'e2e/gallery/walk-through.mjs'), 'utf8');
  const [, steps] = /^const STEPS = \{\n(.*?)^\};/ms.exec(walk);
  const names = [...steps.matchAll(/^ {2}'?([\w-]+)'?: /gm)].map(([, name]) => name);
  assert.deepEqual(WALK_PARTS.join(' ').split(' ').sort(), names.sort());
});

const scenarios = ['scenarios', 'governance'].flatMap((folder) =>
  readdirSync(join(ROOT, 'e2e/src', folder)).map((file) => `${folder}/${file}`),
);

test('every scenario is named in the map, so that a targeted change can reach it', () => {
  const named = Object.values(map.paths).flatMap(({ e2e }) => (Array.isArray(e2e) ? e2e : []));
  for (const file of scenarios) {
    assert.ok(
      named.some((part) => file.includes(part)),
      `${file}: add its name to the paths in scripts/ci/map.json that it proves`,
    );
  }
});

test('a change to any workspace runs its tests, and what starts it on the real stack', () => {
  const REAL = ['e2e', 'browser', 'demo', 'gallery', 'hosted', 'clis'];
  for (const { folder } of workspaces.filter(({ folder }) => folder !== 'e2e')) {
    const { tier, jobs } = planFor([`${folder}/src/made-up.ts`]);
    if (tier === 'full') continue;
    assert.ok(jobs.static.run && jobs.unit.run, folder);
    // Only tests use it, and those that do are found by their imports.
    if (folder === 'packages/testing') continue;
    assert.ok(
      REAL.some((name) => jobs[name].run),
      `${folder}: nothing that starts it runs`,
    );
  }
});

test('whatever the offline stack runs of the adapters reaches scenarios', () => {
  // Followed through the imports, from the scripted harness and the local provider.
  const found = new Set();
  const follow = (path) => {
    if (found.has(path)) return;
    found.add(path);
    const code = readFileSync(join(ROOT, path), 'utf8');
    for (const [, name] of code.matchAll(/^(?:import|export|\}) (?!type).*?from '(\.[^']+)';$/gm)) {
      follow(join(path, '..', name));
    }
  };
  follow('packages/harness-adapters/src/fake/adapter.ts');
  follow('packages/compute-adapters/src/local/adapter.ts');
  assert.ok(found.size > 20, `followed only ${found.size} files`);
  for (const path of found) assert.ok(planFor([path]).jobs.e2e.run, `${path} reaches no scenario`);
});

test('everything that the map names exists', () => {
  const pages = readFileSync(join(ROOT, 'e2e/gallery/app.mjs'), 'utf8').matchAll(/\bname: '([\w-]+)'/g);
  const pageNames = [...pages].map(([, name]) => name);
  const walk = readFileSync(join(ROOT, 'e2e/gallery/walk-through.mjs'), 'utf8');
  for (const [path, { demo = [], steps = [], e2e = [] }] of Object.entries(map.paths)) {
    // The rest is not in the image.
    if (/^(apps|packages|deploy|e2e)\//.test(path)) {
      const folder = path.slice(0, path.lastIndexOf('/'));
      const start = path.slice(folder.length + 1);
      assert.ok(existsSync(join(ROOT, folder)), path);
      assert.ok(
        readdirSync(join(ROOT, folder)).some((name) => name.startsWith(start)),
        path,
      );
    }
    for (const part of demo === true ? [] : demo) {
      assert.ok(
        pageNames.some((name) => name.includes(part)),
        `${path}: no page has ${part} in its name`,
      );
    }
    for (const step of steps === true ? [] : steps) {
      assert.match(walk, new RegExp(`^  '?${step}'?: `, 'm'), `${path}: ${step}`);
    }
    for (const part of e2e === true ? [] : e2e) {
      assert.ok(
        scenarios.some((file) => file.includes(part)),
        `${path}: no scenario has ${part} in its name`,
      );
    }
  }
});

test('every feature of the web app is in the map', () => {
  for (const name of readdirSync(join(ROOT, 'apps/web/src/features'))) {
    // Used by many, so everything runs.
    if (name !== 'harnesses') assert.ok(`apps/web/src/features/${name}/` in map.paths, name);
  }
});
