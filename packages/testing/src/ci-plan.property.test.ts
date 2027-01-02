import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fc } from '@yoke/contracts/testing';
import { expect, it } from 'vitest';

interface Change {
  status: string;
  path: string;
}
interface Job {
  run: boolean;
  args: string;
}
interface Plan {
  tier: string;
  jobs: Record<string, Job>;
}
interface Workspace {
  folder: string;
  name: string;
  uses: string[];
}
interface Planner {
  plan: (input: { changes: Change[]; tier?: string; workspaces: Workspace[]; map: unknown }) => Plan;
  readWorkspaces: () => Workspace[];
  readMap: () => unknown;
}

const ROOT = join(import.meta.dirname, '../../..');
const planner = (await import(join(ROOT, 'scripts/ci/plan.mjs'))) as Planner;
const [workspaces, map] = [planner.readWorkspaces(), planner.readMap()];
const plan = (changes: Change[], tier: string) => planner.plan({ changes, tier, workspaces, map });

const files = ['apps', 'packages', 'e2e', 'scripts', 'deploy', 'assets'].flatMap((folder) =>
  readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)))
    .filter((path) => !/(^|\/)(node_modules|dist)\//.test(path)),
);
const change = fc.record({
  status: fc.constantFrom('A', 'M', 'D'),
  path: fc.oneof(
    { weight: 8, arbitrary: fc.constantFrom(...files) },
    fc.constantFrom(
      'docs/new.md',
      'README.md',
      'new.txt',
      'apps/web/src/new.css',
      'apps/new/src/new.ts',
      'compose.yaml',
    ),
  ),
});
/** Some changes, and the same ones with more. */
const grown = fc
  .uniqueArray(change, { selector: ({ path }) => path, maxLength: 8 })
  .chain((all) => fc.record({ all: fc.constant(all), some: fc.subarray(all) }));
const words = ({ args }: Job) => args.split(' ');

it('a change that has more in it is never checked less', () => {
  fc.assert(
    fc.property(grown, ({ all, some }) => {
      const [less, more] = [plan(some, 'affected'), plan(all, 'affected')];
      if (plan(some, 'auto').tier === 'full') expect(plan(all, 'auto').tier).toBe('full');
      // Some changes get the full set whatever was asked for.
      if (less.tier === 'full') expect(more.tier).toBe('full');
      if (more.tier === 'full') {
        expect(Object.entries(more.jobs).filter(([, { run }]) => !run)).toEqual([]);
        return;
      }
      for (const [name, job] of Object.entries(less.jobs)) {
        if (!job.run) continue;
        const wider = more.jobs[name];
        expect(wider?.run, name).toBe(true);
        // Without arguments a job does all that it can.
        if (wider && wider.args !== '') expect(words(wider)).toEqual(expect.arrayContaining(words(job)));
      }
    }),
  );
});

it('everything that uses a changed workspace has its types checked', () => {
  const uses = (one: Workspace, name: string): boolean =>
    one.name === name ||
    one.uses.some((used) => workspaces.some((other) => other.name === used && uses(other, name)));
  fc.assert(
    fc.property(grown, ({ all }) => {
      const product = all.filter(({ path }) => !path.endsWith('.md'));
      const changed = workspaces.filter(({ folder }) =>
        product.some(({ path }) => path.startsWith(`${folder}/`)),
      );
      const { tier, jobs } = plan(product, 'affected');
      fc.pre(tier === 'affected');
      const expected = workspaces.filter((one) => changed.some(({ name }) => uses(one, name)));
      for (const { name } of expected) expect(jobs['static']?.args).toContain(`--filter ${name} `);
    }),
  );
});
