import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { credentialEmail, credentialProblem } from '../credentials.ts';
import type { HarnessSignIn, SignInOptions } from '../sign-in.ts';
import { GoogleStub } from '../testing/google-stub.ts';
import { startAntigravitySignIn } from './sign-in.ts';

let google: GoogleStub;
let home: string;
const open: HarnessSignIn[] = [];

beforeEach(async () => {
  google = await GoogleStub.start();
  home = await mkdtemp(join(tmpdir(), 'sign-in-'));
});
afterEach(async () => {
  for (const signIn of open.splice(0)) await signIn.end();
  await google.close();
  await rm(home, { recursive: true, force: true });
});

const person = { email: 'person@example.test' };
async function start(options: Partial<SignInOptions> = {}): Promise<HarnessSignIn> {
  const signIn = await startAntigravitySignIn({ home, command: google.command, ...options });
  open.push(signIn);
  return signIn;
}
/** A program that prints this and then waits, or ends with a code. */
const program = async (words: string, end = 'setInterval(() => {}, 1000)'): Promise<string[]> => {
  const path = join(home, 'program.mjs');
  await writeFile(path, `process.stdout.write(${JSON.stringify(words)});\n${end};\n`);
  return [process.execPath, path];
};

describe('signing in to Antigravity', () => {
  it('gives an address, takes the code, and returns the login', async () => {
    const signIn = await start();
    expect(signIn.authorizationUrl).toMatch(/^https:\/\/accounts\.google\.com\//);
    const step = await signIn.answer({ code: google.signIn(signIn.authorizationUrl, person) });
    expect(step).toMatchObject({ step: 'done', email: person.email });
    if (step.step !== 'done') throw new Error('not done');
    expect(JSON.parse(step.credential)).toMatchObject({
      token: { refresh_token: expect.stringContaining('1//') as string },
    });
    expect(credentialProblem('antigravity', 'subscription_stored', step.credential)).toBeNull();
    expect(credentialEmail('antigravity', step.credential)).toBe(person.email);
  });

  it('takes the whole address of the page as well', async () => {
    const signIn = await start();
    const code = google.signIn(signIn.authorizationUrl, person);
    const page = `https://antigravity.google/oauth-callback?${new URLSearchParams({ state: 's', code }).toString()}`;
    expect(await signIn.answer({ code: page })).toMatchObject({ step: 'done' });
  });

  it('asks which plan when there are several', async () => {
    const signIn = await start();
    const plans = ['Google AI Pro', 'Example Workspace'];
    const asked = await signIn.answer({
      code: google.signIn(signIn.authorizationUrl, { ...person, plans }),
    });
    expect(asked).toEqual({ step: 'choose_plan', email: person.email, plans });
    const done = await signIn.answer({ plan: 1 });
    expect(done.step === 'done' && done.credential).toContain('Example Workspace');
  });

  it('says that a code was refused, without repeating it', async () => {
    const signIn = await start();
    const other = await start({ home: await mkdtemp(join(home, 'other-')) });
    // The code of another sign-in, which has another verifier.
    const code = google.signIn(other.authorizationUrl, person);
    const error = await signIn.answer({ code }).catch((problem: unknown) => problem);
    expect(error).toMatchObject({ problem: 'code_refused' });
    expect((error as Error).message).not.toContain(code);
  });

  it('passes on why Google refuses the person', async () => {
    const signIn = await start();
    const refusal = 'Antigravity is not available in your country.';
    const code = google.signIn(signIn.authorizationUrl, { ...person, refusal });
    await expect(signIn.answer({ code })).rejects.toMatchObject({ problem: 'refused', message: refusal });
  });

  it('says when Google cannot be reached, and when there is no program', async () => {
    const signIn = await start();
    const code = google.signIn(signIn.authorizationUrl, person);
    await google.close();
    await expect(signIn.answer({ code })).rejects.toMatchObject({ problem: 'unavailable' });
    google = await GoogleStub.start();
    await expect(start({ command: ['/nowhere/agy'] })).rejects.toMatchObject({ problem: 'unavailable' });
  });

  it('does not send anybody to an address that is not one of Google', async () => {
    const command = await program('Open:\n  https://accounts.google.com.example.test/o/oauth2/auth\n');
    await expect(start({ command })).rejects.toMatchObject({ problem: 'failed' });
  });

  it('gives up when the program says nothing or ends early', async () => {
    const silent = await program('Please wait\n');
    await expect(start({ command: silent, stepTimeoutMs: 200 })).rejects.toMatchObject({
      problem: 'unavailable',
    });
    const ending = await program('Error: ya29.secret is not valid\n', 'process.exit(1)');
    await expect(start({ command: ending })).rejects.toMatchObject({
      problem: 'refused',
      message: '[redacted] is not valid',
    });
  });

  it('ends before the program gives up, and says so when that was first', async () => {
    const words = 'https://accounts.google.com/o/oauth2/auth?x=1\n';
    const late = 'Error: login timed out after 5m0s waiting for authorization code\n';
    const command = await program(
      words,
      `process.stdin.once('data', () => { process.stderr.write(${JSON.stringify(late)}); process.exit(1); })`,
    );
    const signIn = await start({ command });
    expect(signIn.waitsMs).toBeLessThan(5 * 60_000);
    await expect(signIn.answer({ code: 'late' })).rejects.toMatchObject({ problem: 'expired' });
  });

  it('takes one code, and a plan only when it asked for one', async () => {
    const signIn = await start();
    await expect(signIn.answer({ plan: 0 })).rejects.toMatchObject({ problem: 'failed' });
    const waiting = signIn.answer({ code: 'synthetic' });
    await expect(signIn.answer({ code: 'synthetic' })).rejects.toMatchObject({ problem: 'failed' });
    await expect(waiting).rejects.toMatchObject({ problem: 'code_refused' });
  });

  it('ends the program at any time', async () => {
    const signIn = await start();
    await signIn.end();
    await signIn.end();
    await expect(signIn.answer({ code: 'synthetic' })).rejects.toMatchObject({ problem: 'failed' });
    expect(existsSync(join(home, '.gemini'))).toBe(false);
  });
});
