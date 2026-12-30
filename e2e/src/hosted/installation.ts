import { existsSync, readFileSync } from 'node:fs';
import {
  AccessOpened,
  AccessServerFrame,
  SUPPORTED_HARNESS_VERSIONS,
  type ComputeKind,
  type HarnessKind,
} from '@yoke/contracts';
import type { Conversation } from '../support/conversation.ts';
import { until } from '../support/settings.ts';

// What the live tests share: the credentials that e2e/hosted-live.sh passes on, and a terminal.

export const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`needs ${name}: use e2e/hosted-live.sh`);
  return value;
};

const HARNESSES = [
  { kind: 'claude-code', version: SUPPORTED_HARNESS_VERSIONS['claude-code'] },
  { kind: 'codex', version: SUPPORTED_HARNESS_VERSIONS.codex },
] as const;

export const harness = required('HOSTED_HARNESS') as HarnessKind;
const harnesses = HARNESSES.filter(({ kind }) => kind === harness);
export const providers: Partial<Record<ComputeKind, () => { config: object; credentials: object }>> = {
  daytona: () => ({
    config: { region: required('DAYTONA_REGION'), harnesses },
    credentials: { apiKey: required('DAYTONA_API_KEY') },
  }),
  'aws-ec2': () => ({
    config: { region: required('AWS_REGION'), instanceType: 't3.small', harnesses },
    credentials: {
      accessKeyId: required('AWS_ACCESS_KEY_ID'),
      secretAccessKey: required('AWS_SECRET_ACCESS_KEY'),
      ...(process.env['AWS_SESSION_TOKEN'] && { sessionToken: process.env['AWS_SESSION_TOKEN'] }),
    },
  }),
  railway: () => ({
    config: {
      projectId: required('RAILWAY_PROJECT_ID'),
      environment: required('RAILWAY_ENVIRONMENT'),
      harnesses,
    },
    credentials: { token: required('RAILWAY_TOKEN') },
  }),
};
export const kind = required('HOSTED_PROVIDER') as ComputeKind;

const CODEX_FILE = '/creds/.codex/auth.json';
export const login = (): string => {
  if (harness === 'claude-code') return required('CLAUDE_CODE_OAUTH_TOKEN');
  if (!existsSync(CODEX_FILE)) throw new Error('Codex is not signed in');
  return readFileSync(CODEX_FILE, 'utf8');
};

const started = performance.now();
export const report = (what: string): void => {
  console.log(`[${((performance.now() - started) / 1000).toFixed(1)} s] ${what}`);
};
export const timed = async <T>(what: string, work: () => Promise<T>): Promise<T> => {
  const since = performance.now();
  const result = await work();
  report(`${what}: took ${((performance.now() - since) / 1000).toFixed(1)} s`);
  return result;
};

/** Runs one command in a new terminal and returns everything that was shown. */
export async function inTerminal({ browser, path }: Conversation, command: string): Promise<string> {
  const opened = await browser.post(`${path}/access`, AccessOpened, { kind: 'terminal' });
  const socket = browser.openSocket(`${opened.streamPath}?ticket=${opened.ticket}`);
  const frames: AccessServerFrame[] = [];
  let text = '';
  let problem: string | undefined;
  socket.on('message', (data: Buffer, isBinary) => {
    if (isBinary) text += data.toString();
    else frames.push(AccessServerFrame.parse(JSON.parse(data.toString())));
  });
  socket.on('error', (error) => (problem = error.message));
  try {
    await until('the shell', 30, () => {
      if (problem !== undefined) throw new Error(problem);
      const ended = frames.find(({ type }) => type === 'ended');
      if (ended) throw new Error(`the terminal ended: ${JSON.stringify(ended)}`);
      return frames.some(({ type }) => type === 'ready');
    });
    // Only the shell can say this: the echo of what was typed has the sum in it.
    socket.send(Buffer.from(`${command}; echo "end-$((40 + 2))"\r`), { binary: true });
    await until('the output', 30, () => text.includes('end-42'));
    return text;
  } finally {
    socket.close();
  }
}
