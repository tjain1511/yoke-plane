import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { writeAwsProfile } from './aws-profile.ts';
import {
  type CredentialEndpoint,
  type CredentialEndpointOptions,
  openCredentialEndpoint,
} from './credential-endpoint.ts';

let endpoint: CredentialEndpoint | undefined;
afterEach(() => endpoint?.close());

const EXPIRES = '2026-12-29T10:00:00.000Z';
const VALUES = { AWS_ACCESS_KEY_ID: 'id', AWS_SECRET_ACCESS_KEY: 'key', AWS_SESSION_TOKEN: 'session' };

async function open(options: Partial<CredentialEndpointOptions> = {}): Promise<CredentialEndpoint> {
  const asked = { ok: true, values: VALUES, expiresAt: EXPIRES } as const;
  endpoint = await openCredentialEndpoint({ aws: true, ask: () => Promise.resolve(asked), ...options });
  return endpoint;
}
const variable = ({ env }: CredentialEndpoint, name: string): string => env[name] ?? '';
async function get(url: string, authorization?: string, method = 'GET') {
  const response = await fetch(url, {
    method,
    headers: authorization === undefined ? {} : { authorization },
  });
  return { status: response.status, body: await response.json() };
}

describe('the credential endpoint', () => {
  it('answers in its own form and in the one that AWS SDKs read', async () => {
    const opened = await open();
    const url = variable(opened, 'YOKE_CREDENTIALS_URL');
    expect(await get(url, `Bearer ${variable(opened, 'YOKE_CREDENTIALS_TOKEN')}`)).toEqual({
      status: 200,
      body: { values: VALUES, expiresAt: EXPIRES },
    });
    const aws = variable(opened, 'AWS_CONTAINER_CREDENTIALS_FULL_URI');
    // The SDKs send the variable as it is.
    expect(await get(aws, variable(opened, 'AWS_CONTAINER_AUTHORIZATION_TOKEN'))).toEqual({
      status: 200,
      body: { AccessKeyId: 'id', SecretAccessKey: 'key', Token: 'session', Expiration: EXPIRES },
    });
  });

  it('serves AWS programs that only read a profile, which is gone afterwards', async () => {
    const opened = await open();
    const directory = join(await mkdtemp(join(tmpdir(), 'yoke "aws" ')), 'turn');
    const profile = await writeAwsProfile(directory, { region: 'eu-west-1' });
    const config = await readFile(profile.env['AWS_CONFIG_FILE'] ?? '', 'utf8');
    expect(config).toMatch(/^\[default\]\nregion = eu-west-1\n[^]*\[profile yoke\]\nregion = eu-west-1\n/);
    const files = await Promise.all(
      (await readdir(directory)).map((name) => readFile(join(directory, name), 'utf8')),
    );
    expect(files.join('')).not.toContain(opened.token);
    // As the AWS CLI runs it.
    const command = /^credential_process = (.*)$/m.exec(config)?.[1] ?? '';
    const run = (env: object) => promisify(execFile)('sh', ['-c', command], { env: { ...env } });
    expect(JSON.parse((await run(opened.env)).stdout)).toEqual({
      Version: 1,
      AccessKeyId: 'id',
      SecretAccessKey: 'key',
      SessionToken: 'session',
      Expiration: EXPIRES,
    });
    await expect(run({})).rejects.toThrow(/AWS keys are only there during a turn/);
    await profile.remove();
    await expect(readdir(directory)).rejects.toThrow(/ENOENT/);
  });

  it('refuses whoever does not have the token of this turn', async () => {
    let asked = 0;
    const ask = () => Promise.resolve({ ok: false, error: String(++asked) } as const);
    const first = await open({ ask });
    const url = variable(first, 'YOKE_CREDENTIALS_URL');
    for (const authorization of [undefined, '', 'Bearer ', 'Bearer wrong', `${first.token}x`]) {
      expect((await get(url, authorization)).status).toBe(401);
    }
    const second = await openCredentialEndpoint({ aws: false, ask });
    expect((await get(variable(second, 'YOKE_CREDENTIALS_URL'), first.token)).status).toBe(401);
    second.close();
    expect(asked).toBe(0);
  });

  it('serves nothing else', async () => {
    const opened = await open({ aws: false });
    expect(Object.keys(opened.env)).toEqual(['YOKE_CREDENTIALS_URL', 'YOKE_CREDENTIALS_TOKEN']);
    const url = variable(opened, 'YOKE_CREDENTIALS_URL');
    expect((await get(url.replace('environment', 'aws'), opened.token)).status).toBe(404);
    expect((await get(url, opened.token, 'POST')).status).toBe(405);
  });

  it('is reached from this machine only', async () => {
    const { hostname, port } = new URL(variable(await open(), 'YOKE_CREDENTIALS_URL'));
    expect(hostname).toBe('127.0.0.1');
    const others = Object.values(networkInterfaces()).flatMap((all) =>
      (all ?? []).filter(({ family, internal }) => family === 'IPv4' && !internal),
    );
    for (const { address } of others) {
      const refused = await new Promise((resolve) => {
        const socket = connect(Number(port), address);
        socket.once('error', () => {
          resolve(true);
        });
        socket.once('connect', () => {
          socket.destroy();
          resolve(false);
        });
      });
      expect(refused).toBe(true);
    }
  });

  it('asks once for requests at the same time, and limits how many there are', async () => {
    let asked = 0;
    let answerAll = (): void => undefined;
    const source = new Promise<void>((resolve) => (answerAll = resolve));
    const ask = async () => {
      asked++;
      await source;
      return { ok: false, error: 'the source is away' } as const;
    };
    const opened = await open({ ask, limits: { burst: 3, perSecond: 0.001 } });
    const url = variable(opened, 'YOKE_CREDENTIALS_URL');
    const requests = Array.from({ length: 5 }, () => get(url, opened.token));
    // The two beyond the limit are refused at once, so the three others have arrived when they are.
    let refused = 0;
    await new Promise<void>((resolve) => {
      for (const request of requests) {
        void request.then(() => {
          if (++refused === 2) resolve();
        });
      }
    });
    answerAll();
    const answers = await Promise.all(requests);
    expect(answers.map(({ status }) => status).sort()).toEqual([429, 429, 503, 503, 503]);
    expect(answers).toContainEqual({ status: 503, body: { error: 'the source is away' } });
    expect(asked).toBe(1);
  });
});
