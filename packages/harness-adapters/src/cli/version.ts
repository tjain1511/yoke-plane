import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cleanEnv } from '../clean-env.ts';
import type { CliHarnessOptions } from './options.ts';

/** What a vendor CLI is called, for people and on the PATH. */
export interface CliName {
  label: string;
  binary: string;
}

export class HarnessNotInstalledError extends Error {
  override readonly name = 'HarnessNotInstalledError';
  readonly code = 'harness_not_installed';
  constructor({ label, binary }: CliName) {
    super(`${label} is not installed on this machine: "${binary}" was not found`);
  }
}

/** The version the installed CLI reports. Throws `HarnessNotInstalledError` if there is none. */
export async function cliVersion(name: CliName, options: CliHarnessOptions): Promise<string> {
  const [command, ...args] = options.command ?? [name.binary];
  try {
    const { stdout } = await promisify(execFile)(command, [...args, '--version'], {
      env: cleanEnv(options.baseEnv ?? process.env, {}),
      timeout: 15_000,
    });
    const version = /\d+\.\d+\.\d+\S*/.exec(stdout)?.[0];
    if (!version) throw new Error(`${name.label} did not report a version`);
    return version;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HarnessNotInstalledError(name);
    throw error;
  }
}
