import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrationProblems } from './migrations.mjs';

const files = (...names) => new Map(names.map((name) => [name, `content of ${name}`]));
const base = files('0001_a.sql', '0002_b.sql');
const plus = (from, ...names) => new Map([...from, ...files(...names)]);

test('accepts a branch without migrations, and new ones at the end', () => {
  assert.deepEqual(migrationProblems({ tip: base, fork: base, head: base }), []);
  const head = plus(base, '0003_c.sql', '0005_d.sql');
  assert.deepEqual(migrationProblems({ tip: base, fork: base, head }), []);
});

test('refuses one that sorts before the newest of the base, and names a free number', () => {
  const fork = files('0001_a.sql', '0003_c.sql');
  const problems = migrationProblems({ tip: fork, fork, head: plus(fork, '0002_late.sql') });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^0002_late\.sql does not come after 0003_c\.sql/);
  assert.match(problems[0], /git mv \S+\/0002_late\.sql \S+\/0004_late\.sql$/);
});

test('compares with the base as it is now, not as it was when the branch began', () => {
  // Both branches took 0003. The other one was merged first.
  const tip = plus(base, '0003_theirs.sql', '0004_theirs.sql');
  const problems = migrationProblems({ tip, fork: base, head: plus(base, '0003_ours.sql') });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /0005_ours\.sql$/);
  // The same number is refused too, whatever the names sort like.
  const same = migrationProblems({ tip, fork: base, head: plus(base, '0004_zz.sql') });
  assert.match(same[0], /0005_zz\.sql$/);
  // What the branch does not have yet is no fault of the branch.
  assert.deepEqual(migrationProblems({ tip, fork: base, head: base }), []);
});

test('refuses a migration of the base that was changed, renamed or deleted', () => {
  const changed = new Map(base).set('0002_b.sql', 'other');
  assert.match(migrationProblems({ tip: base, fork: base, head: changed })[0], /^0002_b\.sql .* changed it/);
  const renamed = files('0001_a.sql', '0003_b.sql');
  assert.match(
    migrationProblems({ tip: base, fork: base, head: renamed })[0],
    /^0002_b\.sql .* renamed or deleted it/,
  );
});

test('accepts a branch whose own migration was merged already', () => {
  const both = plus(base, '0003_c.sql');
  assert.deepEqual(migrationProblems({ tip: both, fork: base, head: both }), []);
});
