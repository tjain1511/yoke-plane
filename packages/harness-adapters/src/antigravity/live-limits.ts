import type { PlanLimits } from '@yoke/contracts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cleanEnv } from '../clean-env.ts';
import { writeHomeFiles } from '../cli/home.ts';
import { LimitsUnavailableError, type ReadLimitsOptions } from '../vendor-limits.ts';
import { parseUsage, USAGE_ARGS } from './limits.ts';
import { CLI_ENV, isRenewable, loginFiles } from './login-file.ts';

const TIMEOUT_MS = 20_000;

/**
 * Asks with the CLI itself. It may renew the access token for that; the copy that it writes is deleted with its
 * HOME, and the stored login still works (ADR 0032).
 */
export async function readAntigravityLimits(
  login: string,
  { home, command = ['agy'], baseEnv = process.env, timeoutMs = TIMEOUT_MS }: ReadLimitsOptions,
): Promise<PlanLimits> {
  if (!isRenewable(login)) throw new LimitsUnavailableError('login_refused', 'the login cannot be renewed');
  const files = Object.entries(loginFiles(login)).map(([path, content]) => ({ path, content }));
  await writeHomeFiles(home, files);
  const [program = 'agy', ...leading] = command;
  let output: string;
  try {
    const { stdout } = await promisify(execFile)(program, [...leading, ...USAGE_ARGS], {
      cwd: home,
      env: { ...cleanEnv(baseEnv, CLI_ENV), HOME: home },
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
    output = stdout;
  } catch (error) {
    // It asks to sign in also when it only cannot reach Google, so nothing can be said about the login.
    throw new LimitsUnavailableError('unavailable', `the Antigravity CLI ${howItFailed(error)}`);
  }
  return parseUsage(output);
}

/** For the log. Its own words stay out of it, because they can name the account. */
function howItFailed(error: unknown): string {
  const { killed, stderr } = error as { killed?: boolean; stderr?: string };
  if (killed) return 'took too long';
  if (stderr === undefined || stderr === '') return 'could not be run, or ended without a word';
  return stderr.includes('Please sign in') ? 'asked to sign in' : 'ended with an error';
}
