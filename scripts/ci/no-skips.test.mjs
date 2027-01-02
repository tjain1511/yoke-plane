import assert from 'node:assert/strict';
import { test } from 'node:test';
import NoSkips, { ALLOWED, notAllowed } from './no-skips.mjs';

const moduleWith = (...names) => ({
  relativeModuleId: 'a.test.ts',
  children: { allTests: (state) => (state === 'skipped' ? names.map((fullName) => ({ fullName })) : []) },
});

/** The exit code that the reporter leaves. */
function codeOf(modules, { flag = '1', config = {} } = {}) {
  const before = { code: process.exitCode, flag: process.env.YOKE_NO_SKIPS, log: console.log };
  const reporter = new NoSkips();
  reporter.onInit({ config });
  process.env.YOKE_NO_SKIPS = flag;
  console.log = () => {};
  try {
    reporter.onTestRunEnd(modules);
    return process.exitCode ?? 0;
  } finally {
    console.log = before.log;
    process.exitCode = before.code;
    if (before.flag === undefined) delete process.env.YOKE_NO_SKIPS;
    else process.env.YOKE_NO_SKIPS = before.flag;
  }
}

test('a skipped test fails the run only where everything has to run', () => {
  assert.equal(codeOf([moduleWith()]), 0);
  assert.equal(codeOf([moduleWith(), moduleWith('waits for Dex')]), 1);
  assert.equal(codeOf([moduleWith('waits for Dex')], { flag: '' }), 0);
  assert.equal(codeOf([moduleWith('another name')], { config: { testNamePattern: /x/ } }), 0);
});

test('only what the list names may be skipped, with a reason', () => {
  const list = [{ test: 'a.test.ts > one', why: 'an example' }];
  assert.deepEqual(notAllowed(['a.test.ts > one', 'a.test.ts > two'], list), ['a.test.ts > two']);
  for (const { test, why } of ALLOWED) assert.ok(test.includes(' > ') && why, 'a test and a reason');
});
