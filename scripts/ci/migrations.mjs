// Refuses migrations that an installation could not apply:
//
//   node scripts/ci/migrations.mjs <newest commit of the base branch> <head>
//
// CI starts from an empty database, where any order works. An installation has the migrations of the base branch
// already, and its migrator refuses a file that sorts before one of them, or that changed after it was applied.
// Node only, no packages, so it runs before anything is installed.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FOLDER = 'packages/db/migrations/';
const numberOf = (name) => Number.parseInt(name, 10);

/**
 * Each argument maps the names of migrations to what identifies their content: `tip` at the newest commit of the
 * base branch, `fork` where the branch left it, `head` on the branch. Returns what is wrong, in sentences.
 */
export function migrationProblems({ tip, fork, head }) {
  const problems = [];
  // What the base got after the branch left it is not the branch's doing, so compare with the fork.
  for (const [name, content] of fork) {
    if (!head.has(name)) {
      problems.push(
        `${name} is on the base branch already, and this branch renamed or deleted it. ` +
          'Put the file back, and make the change in a new migration.',
      );
    } else if (head.get(name) !== content) {
      problems.push(
        `${name} is on the base branch already, and this branch changed it. Installations have applied it. ` +
          'Undo the change, and make it in a new migration.',
      );
    }
  }
  const newest = [...tip.keys()].sort().at(-1);
  if (newest === undefined) return problems;
  const added = [...head.keys()].filter((name) => !fork.has(name) && tip.get(name) !== head.get(name));
  let free = Math.max(...[...tip.keys(), ...head.keys()].map(numberOf));
  for (const name of added.sort()) {
    if (numberOf(name) > numberOf(newest)) continue;
    free += 1;
    const renamed = `${String(free).padStart(4, '0')}${name.slice(4)}`;
    problems.push(
      `${name} does not come after ${newest}, the newest migration of the base branch, so an installation that ` +
        `has that one refuses to start. Merge the base branch into yours, then: ` +
        `git mv ${FOLDER}${name} ${FOLDER}${renamed}`,
    );
  }
  return problems;
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

function migrationsAt(commit) {
  const lines = git('ls-tree', commit, FOLDER).split('\n').filter(Boolean);
  const files = lines.map((line) => /^\d+ blob (\w+)\t(.+)$/.exec(line)).filter(Boolean);
  return new Map(
    files
      .map(([, blob, path]) => [path.slice(FOLDER.length), blob])
      .filter(([name]) => name.endsWith('.sql')),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [tip, head] = process.argv.slice(2);
  if (!tip || !head) throw new Error('usage: migrations.mjs <newest commit of the base branch> <head>');
  const [atTip, atHead] = [migrationsAt(tip), migrationsAt(head)];
  // Without this the check would pass once the folder moves.
  if (atHead.size === 0) throw new Error(`no migrations in ${FOLDER}`);
  const problems = migrationProblems({
    tip: atTip,
    fork: migrationsAt(git('merge-base', tip, head)),
    head: atHead,
  });
  for (const problem of problems) console.log(`::error title=Migrations::${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`migrations: ${atHead.size} on the branch, ${atTip.size} on the base, in order`);
}
