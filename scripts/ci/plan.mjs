// Decides which checks a change needs: the affected ones, or the full set.
//
//   git diff --name-status --no-renames <base> <head> | node scripts/ci/plan.mjs [--tier auto|affected|full]
//     [--branches <how many feature branches are merged>] [--because <why full was asked for>]
//     [--format text|json|github]
//
// Node only, no packages, so it runs before anything is installed.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = join(import.meta.dirname, '../..');

/** More than this is not a targeted change any more. */
export const MAX_FILES = 40;
export const MAX_WORKSPACES = 3;

/**
 * What decides about a change: which tests exist, which of them run, and what counts as passed. A change to any of
 * it gets the full set, whatever was asked for. scripts/ci/judge.sh adds the opinion of the base branch's copy.
 */
const JUDGE = [
  [/^\.github\//, 'the workflow itself'],
  [/^scripts\/ci\//, 'what chooses and runs the checks'],
  [/(^|\/)vitest[^/]*\.config\.ts$/, 'which tests run'],
  [/^e2e\/(run|hosted)\.sh$/, 'what runs the scenarios'],
];
/** What can break anything, so that tests of the changed packages alone are not enough. */
const FULL = [
  [/^packages\/contracts\/(?!.*\.test\.ts$)/, 'the contracts between all parts'],
  [/^packages\/domain\/(?!.*\.test\.ts$)/, 'the rules that all services share'],
  [/^packages\/db\/migrations\//, 'a migration of the database'],
  [/^(pnpm-lock\.yaml|pnpm-workspace\.yaml|(.+\/)?package\.json|\.nvmrc)$/, 'dependencies'],
  [/(^|\/)(tsconfig[^/]*\.json|vite\.config\.ts|eslint\.config\.js)$/, 'tooling'],
  [/^\.(prettierrc|prettierignore|editorconfig|containerignore)$/, 'tooling'],
  [/^scripts\/bundle\.mjs$/, 'tooling'],
  [/(^|\/)(Containerfile[^/]*|compose\.yaml)$|^deploy\/(compose|containers)\//, 'containers'],
];
const DOCUMENTS = /^docs\/|(^|\/)[^/]+\.md$|^(LICENSE|\.gitignore|\.env[^/]*\.example)$/;
const CODE = /\.(ts|tsx|js|mjs)$/;
const TEST = /\.test\.tsx?$/;
/** What the tests with the real programs of the vendors go through (vitest.clis.config.ts). */
const WITH_CLIS = /^(apps\/(runtime|sign-in)|packages\/(harness-adapters|testing\/fixtures))\//;
const IN_WORKSPACE = /^(apps|packages)\//;
const IN_SOURCES = /^(apps|packages)\/[^/]+\/src\//;

const quote = (word) => (/^[\w@./:=-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`);
const words = (list) => list.map(quote).join(' ');
const unique = (list) => [...new Set(list)].sort();

/** Every workspace, with the ones it uses itself. */
export function readWorkspaces(root = ROOT) {
  const folders = ['apps', 'packages'].flatMap((group) =>
    readdirSync(join(root, group)).map((name) => `${group}/${name}`),
  );
  return [...folders, 'e2e']
    .filter((folder) => existsSync(join(root, folder, 'package.json')))
    .map((folder) => {
      const { name, scripts, ...rest } = JSON.parse(readFileSync(join(root, folder, 'package.json'), 'utf8'));
      const uses = Object.keys({ ...rest.dependencies, ...rest.devDependencies });
      // Its test support imports the runtime by path.
      if (folder === 'apps/api') uses.push('@yoke/runtime');
      return { folder, name, uses, builds: scripts?.build !== undefined };
    });
}

/** These workspaces and all that use them, directly or not. */
function withDependents(names, workspaces) {
  const found = new Set(names);
  for (let before = -1; before !== found.size;) {
    before = found.size;
    for (const { name, uses } of workspaces) if (uses.some((used) => found.has(used))) found.add(name);
  }
  return found;
}

/**
 * `changes` has `{ status, path }` as git prints them. The result has the tier, the reasons, and for each job
 * whether it runs, its arguments and why.
 */
export function plan({ changes, tier = 'auto', because, branches = 1, workspaces, map }) {
  const product = unique(changes.map(({ path }) => path)).filter((path) => !DOCUMENTS.test(path));
  const folderOf = (path) => workspaces.find(({ folder }) => path.startsWith(`${folder}/`));
  const touched = unique(
    product.filter((path) => !TEST.test(path)).flatMap((path) => folderOf(path)?.name ?? []),
  ).filter((name) => name !== '@yoke/e2e');

  const reasons = (patterns) =>
    patterns.flatMap(([pattern, what]) => {
      const hits = product.filter((path) => pattern.test(path));
      if (hits.length === 0) return [];
      return [`${hits[0]}${hits.length > 1 ? ` and ${hits.length - 1} more` : ''}: ${what}`];
    });
  const judge = reasons(JUDGE);
  const forced = [...judge, ...reasons(FULL)];
  if (product.length > MAX_FILES)
    forced.push(`${product.length} files besides documents, more than ${MAX_FILES}`);
  if (touched.length > MAX_WORKSPACES) {
    forced.push(`${touched.length} workspaces, more than ${MAX_WORKSPACES}: ${touched.join(', ')}`);
  }
  if (branches > 1 && product.length > 0) forced.push(`${branches} feature branches came together`);

  if (tier === 'full' || judge.length > 0 || (tier === 'auto' && forced.length > 0)) {
    const why = tier === 'full' ? [because ?? 'it was asked for'] : forced;
    return { tier: 'full', why, jobs: fullJobs() };
  }
  const why = [
    product.length === 0
      ? 'only documents changed'
      : `${product.length} files in ${touched.length === 0 ? 'no workspace' : touched.join(', ')}`,
    ...forced.map((reason) => `would be full, but \`affected\` was asked for: ${reason}`),
  ];
  return { tier: 'affected', why, jobs: affectedJobs({ changes, product, workspaces, map, folderOf }) };
}

// The tests of scripts/ci are not here: the Plan job runs them for every change, before anything else.
const STATIC_PARTS = {
  lint: ['pnpm lint:apps', 'pnpm lint:rest'],
  types: ['pnpm format:check', 'pnpm typecheck'],
};
const all = (args = '') => ({ run: true, args, why: 'full set' });
const fullJobs = () => ({
  static: all([...STATIC_PARTS.lint, ...STATIC_PARTS.types].join(' && ')),
  unit: all('pnpm test'),
  integration: all('pnpm test:integration'),
  clis: all(),
  build: all('pnpm build'),
  e2e: all(),
  browser: all(),
  demo: all(),
  gallery: all(),
  hosted: all(),
});

function affectedJobs({ changes, product, workspaces, map, folderOf }) {
  const gone = new Set(changes.filter(({ status }) => status === 'D').map(({ path }) => path));
  const there = product.filter((path) => !gone.has(path));
  const jobs = {};
  /** Without a command the job does not run. */
  const job = (name, args, why) => {
    jobs[name] = { run: args !== undefined, args: args ?? '', why };
  };

  const affected = withDependents(unique(product.flatMap((path) => folderOf(path)?.name ?? [])), workspaces);
  const inOrder = workspaces.filter(({ name }) => affected.has(name));
  const filters = (list) => list.map(({ name }) => `--filter ${quote(name)}`).join(' ');

  const code = there.filter((path) => CODE.test(path));
  const steps = [];
  if (there.length > 0)
    steps.push(`prettier --check --ignore-unknown --no-error-on-unmatched-pattern ${words(there)}`);
  if (code.length > 0) steps.push(`eslint --max-warnings 0 --no-warn-ignored ${words(code)}`);
  if (inOrder.length > 0) steps.push(`pnpm ${filters(inOrder)} typecheck`);
  job(
    'static',
    steps.length > 0 ? steps.join(' && ') : undefined,
    steps.length > 0 ? `the changed files, and the types of ${inOrder.length} workspaces` : 'no code changed',
  );

  // Vitest follows imports, also from one workspace into another. What is not imported (styles, pages, fixtures,
  // files that are gone) is covered by all tests of its workspace.
  const tested = product.filter((path) => IN_WORKSPACE.test(path));
  const imported = tested.filter((path) => CODE.test(path) && IN_SOURCES.test(path) && !gone.has(path));
  const whole = tested
    .filter((path) => !imported.includes(path))
    .flatMap((path) => folderOf(path) ?? [])
    .map(({ folder }) => `${folder}/src/`);
  const extra = (kind) =>
    map.alsoTest
      .filter(({ changed }) => tested.some((path) => changed.some((start) => path.startsWith(start))))
      .flatMap((entry) => entry[kind] ?? []);
  const vitest = (kind, config, folders) => {
    const named = unique([...folders, ...extra(kind)]);
    const commands = [];
    if (imported.length > 0)
      commands.push(`vitest related --run --passWithNoTests${config} ${words(imported)}`);
    if (named.length > 0) commands.push(`vitest run --passWithNoTests${config} ${words(named)}`);
    return commands.length > 0 ? commands.join(' && ') : undefined;
  };
  job(
    'unit',
    vitest('unit', '', whole),
    tested.length > 0 ? 'the tests that import what changed' : 'no app and no package changed',
  );

  const withDatabase = ['apps/api', 'apps/worker', 'apps/gateway', 'packages/db', 'packages/secrets'];
  const services = inOrder.filter(({ folder }) => withDatabase.includes(folder)).map(({ name }) => name);
  const needsDatabase = services.length > 0 && tested.length > 0;
  job(
    'integration',
    needsDatabase
      ? vitest(
          'integration',
          ' --config vitest.integration.config.ts',
          whole.filter((folder) => withDatabase.some((name) => folder === `${name}/src/`)),
        )
      : undefined,
    needsDatabase ? `reaches ${services.join(', ')}` : 'reaches no service',
  );

  const withClis = product.filter(
    (path) => WITH_CLIS.test(path) && (!TEST.test(path) || path.endsWith('.live.test.ts')),
  );
  job(
    'clis',
    withClis.length > 0 ? '' : undefined,
    withClis.length > 0 ? `because of ${withClis[0]}` : 'nothing that runs a harness changed',
  );

  const built = tested.some((path) => !TEST.test(path)) ? inOrder.filter(({ builds }) => builds) : [];
  job(
    'build',
    built.length > 0 ? `pnpm ${filters(built)} build` : undefined,
    built.length > 0 ? built.map(({ name }) => name).join(', ') : 'nothing that is built changed',
  );

  const chosen = { demo: new Set(), steps: new Set(), e2e: new Set(), gallery: new Set(), hosted: new Set() };
  const causes = { demo: [], steps: [], e2e: [], gallery: [], hosted: [] };
  for (const path of product) {
    if (TEST.test(path)) continue;
    for (const [kind, value] of Object.entries(reach(path, map))) {
      for (const part of value === true ? [true] : value) chosen[kind].add(part);
      causes[kind].push(path);
    }
  }
  const real = (name, kind, nothing) => {
    const parts = [...chosen[kind]].sort();
    if (parts.length === 0) return job(name, undefined, nothing);
    const everything = parts.includes(true);
    const more = causes[kind].length > 1 ? ` and ${causes[kind].length - 1} more` : '';
    job(
      name,
      everything ? '' : words(parts),
      `${everything ? 'all' : parts.join(', ')}, because of ${causes[kind][0]}${more}`,
    );
  };
  real('e2e', 'e2e', 'no service that the scenarios use changed');
  real('browser', 'steps', 'no page changed');
  real('demo', 'demo', 'no page changed');
  real('gallery', 'gallery', 'no component changed');
  real('hosted', 'hosted', 'nothing that only the hosted stack has changed');
  return jobs;
}

/** What the map says about a path, or everything of its kind when it says nothing. */
function reach(path, map) {
  const start = Object.keys(map.paths)
    .filter((start) => path.startsWith(start))
    .sort((a, b) => b.length - a.length)[0];
  if (start !== undefined) return map.paths[start];
  const scenario = /^e2e\/src\/(?:scenarios|governance|afterwards)\/([\w-]+)\.e2e\.ts$/.exec(path);
  if (scenario) return { e2e: [scenario[1]] };
  if (path.startsWith('apps/web/')) return { demo: true, steps: true };
  if (IN_WORKSPACE.test(path) || path.startsWith('e2e/')) return { e2e: true };
  return { demo: true, steps: true, e2e: true, gallery: true, hosted: true };
}

/** What takes longest runs in parts, when all of it runs. A selection stays in one piece. */
export const WALK_PARTS = [
  'first-seconds chat desktop wake',
  'connectors secrets governance costs repositories automation earlier sign-in-error',
];
const DEMO_PARTS = 3;
const INTEGRATION_PARTS = 2;

/**
 * The jobs of GitHub Actions: each has a runner, which does its work one after the other. Every runner builds
 * its images again, so more parts than these gain little and take runners from other branches.
 */
export function runners({ tier, jobs }) {
  const found = [];
  const runner = (name, title, ...work) => {
    const left = work.filter(({ check }) => jobs[check].run);
    if (left.length > 0) found.push({ name, title, work: left });
  };
  const whole = (check) => ({ check, args: jobs[check].args });
  const inParts = (check, title, parts) => {
    parts.forEach((part, index) => {
      const [name, label] =
        parts.length === 1
          ? [check, title]
          : [`${check}-${index + 1}`, `${title} ${index + 1}/${parts.length}`];
      runner(name, label, { check, ...part });
    });
  };
  const numbered = (count) => Array.from({ length: count }, (_, index) => `${index + 1}/${count}`);

  if (tier === 'full') {
    // Lint uses one processor for each of its halves. The components are few, and wait for nobody here.
    const together = (list) => ({ check: 'static', args: `scripts/ci/together.sh ${words(list)}` });
    runner('lint', 'Lint', together(STATIC_PARTS.lint));
    runner(
      'code',
      'Format, types, build, components',
      together(STATIC_PARTS.types),
      whole('build'),
      whole('gallery'),
    );
  } else {
    runner('code', 'Format, lint, types, build', whole('static'), whole('build'));
    runner('gallery', 'Browser, components', whole('gallery'));
  }
  runner('unit', 'Unit and component tests', whole('unit'));
  inParts(
    'integration',
    'Integration tests',
    tier === 'full'
      ? numbered(INTEGRATION_PARTS).map((part) => ({ args: `${jobs.integration.args} --shard=${part}` }))
      : [whole('integration')],
  );
  runner('clis', 'Real CLIs, stand-in model', whole('clis'));
  runner('e2e', 'End to end', whole('e2e'));
  inParts(
    'browser',
    'Browser, real stack',
    jobs.browser.args === '' ? WALK_PARTS.map((args) => ({ args })) : [whole('browser')],
  );
  inParts(
    'demo',
    'Browser, demo pages',
    jobs.demo.args === '' ? numbered(DEMO_PARTS).map((part) => ({ args: '', part })) : [whole('demo')],
  );
  runner('hosted', 'Hosted stack', whole('hosted'));
  return found;
}

export function summary({ tier, why, jobs }) {
  const row = ([name, { run, why }]) =>
    `| ${name} | ${run ? 'runs' : 'skipped'} | ${why.replaceAll('|', '\\|')} |`;
  return [
    `**Tier: ${tier}**`,
    '',
    ...why.map((reason) => `- ${reason}`),
    '',
    '| Check | | Why |',
    '| --- | --- | --- |',
    ...Object.entries(jobs).map(row),
  ].join('\n');
}

export const readMap = () => JSON.parse(readFileSync(join(import.meta.dirname, 'map.json'), 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      tier: { type: 'string', default: 'auto' },
      because: { type: 'string' },
      branches: { type: 'string', default: '1' },
      format: { type: 'string', default: 'text' },
    },
  });
  if (!['auto', 'affected', 'full'].includes(values.tier)) throw new Error(`unknown tier: ${values.tier}`);
  const changes = readFileSync(0, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [status, path] = line.split('\t');
      return { status, path };
    });
  const result = plan({
    changes,
    tier: values.tier,
    because: values.because,
    branches: Number(values.branches),
    workspaces: readWorkspaces(),
    map: readMap(),
  });
  if (values.format === 'json') console.log(JSON.stringify(result, null, 2));
  else if (values.format === 'text') console.log(summary(result));
  else {
    console.log(`tier=${result.tier}`);
    for (const [name, { run, args }] of Object.entries(result.jobs)) {
      console.log(`${name}=${run}`);
      console.log(`${name}_args=${args}`);
    }
    console.log(`runners=${JSON.stringify(runners(result))}`);
  }
}
