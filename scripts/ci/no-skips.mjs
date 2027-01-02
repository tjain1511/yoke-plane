// A reporter for Vitest that fails the run when a test was skipped, while YOKE_NO_SKIPS is set. The images of CI
// have every service and program that the tests ask for, so a test that skips itself there means that something
// did not start, and a green run would have proved nothing.

/** Tests that may be skipped in CI, as `{ test: '<file> > <full name>', why: '…' }`. None today. */
export const ALLOWED = [];

export const notAllowed = (skipped, allowed = ALLOWED) =>
  skipped.filter((name) => !allowed.some(({ test }) => test === name));

export default class NoSkips {
  onInit(vitest) {
    this.vitest = vitest;
  }

  onTestRunEnd(modules) {
    // With a name asked for, by hand, Vitest counts all others as skipped.
    if (!process.env.YOKE_NO_SKIPS || this.vitest.config.testNamePattern) return;
    const skipped = modules.flatMap((module) =>
      [...module.children.allTests('skipped')].map((test) => `${module.relativeModuleId} > ${test.fullName}`),
    );
    const wrong = notAllowed(skipped);
    console.log(`skipped tests: ${skipped.length}, of them not allowed: ${wrong.length}`);
    if (wrong.length === 0) return;
    for (const name of wrong) console.log(` FAIL  skipped, but it has to run here: ${name}`);
    console.log('What did it wait for? Start that service, or name the test in scripts/ci/no-skips.mjs.');
    process.exitCode = 1;
  }
}
