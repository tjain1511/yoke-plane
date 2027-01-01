import {
  type HarnessKind,
  type HarnessSignInAnswer,
  type HarnessSignInProblem,
  LimitsServiceProblem,
  type LimitsServiceRequest,
  PlanLimits,
  type RemoteServer,
  type ServerOAuth,
  type ServerRenewal,
  ServerSignInDone,
  type ServerSignInStart,
  ServerSignInStarted,
  type ServerTool,
  ServerTools,
  type ServerToolsRequest,
  SignInServiceProblem,
  type SignInServiceStart,
  SignInServiceStarted,
  SignInServiceStep,
} from '@yoke/contracts';
import { getHarnessAdapter, LimitsUnavailableError } from '@yoke/harness-adapters';
import type { z } from 'zod';
import type { ApiConfig } from './config.ts';
import { ApiError } from './http/errors.ts';

type Config = Pick<ApiConfig, 'YOKE_SIGN_IN_URL' | 'YOKE_SIGN_IN_TOKEN'>;

/** A little more than the vendor's program may take for one step. */
const TIMEOUT_MS = 75_000;
/** The same for reading limits. */
const LIMITS_TIMEOUT_MS = 25_000;
/** Shorter than the lease of whoever renews (`harness-access.ts`). */
const RENEWAL_TIMEOUT_MS = 50_000;

export const signInFailed = (reason: HarnessSignInProblem, message: string): ApiError =>
  new ApiError('harness_sign_in_failed', message, { details: { reason } });

/** Whether people can connect a subscription of this harness by signing in. */
export const canSignIn = (config: Config, harness: HarnessKind): boolean =>
  config.YOKE_SIGN_IN_URL !== undefined && getHarnessAdapter(harness).startSignIn !== undefined;

/** Whether the vendor's own program can say there how much of a plan is used. */
export const canReadLimits = (config: Config, harness: HarnessKind): boolean =>
  config.YOKE_SIGN_IN_URL !== undefined && getHarnessAdapter(harness).readLimitsWithCli !== undefined;

/**
 * The service that runs the sign-in programs of vendors (ADR 0032). Its answers can hold a login: nothing
 * here logs or repeats one. Every failure is an `ApiError` for the person who signs in.
 */
export class SignInService {
  readonly #config: Config;
  constructor(config: Config) {
    this.#config = config;
  }

  start(id: string, harness: HarnessKind): Promise<SignInServiceStarted> {
    const body: z.infer<typeof SignInServiceStart> = { harness };
    return this.#ask('PUT', `/sign-ins/${id}`, SignInServiceStarted, body);
  }

  answer(id: string, answer: HarnessSignInAnswer): Promise<SignInServiceStep> {
    return this.#ask('POST', `/sign-ins/${id}`, SignInServiceStep, answer);
  }

  /** Ends the program. One that it cannot reach ends by itself in minutes. */
  async cancel(id: string): Promise<void> {
    await this.#call('DELETE', `/sign-ins/${id}`).catch(() => undefined);
  }

  /** The same three for an MCP server that only admits the program of a harness (ADR 0053). */
  startServer(
    id: string,
    harness: HarnessKind,
    server: RemoteServer,
    oauth?: ServerOAuth,
  ): Promise<ServerSignInStarted> {
    const body: z.infer<typeof ServerSignInStart> = { harness, server, oauth };
    return this.#ask('PUT', `/server-sign-ins/${id}`, ServerSignInStarted, body);
  }

  async finishServer(id: string, returnAddress: string): Promise<string> {
    const path = `/server-sign-ins/${id}`;
    return (await this.#ask('POST', path, ServerSignInDone, { returnAddress })).credential;
  }

  async cancelServer(id: string): Promise<void> {
    await this.#call('DELETE', `/server-sign-ins/${id}`).catch(() => undefined);
  }

  /** `refused`: the server does not renew it any more. Never ask twice with the same credential. */
  async renewServer(
    harness: HarnessKind,
    server: RemoteServer,
    credential: string,
  ): Promise<{ credential: string } | { refused: boolean; message: string }> {
    const body: ServerRenewal = { harness, server, credential };
    try {
      return await this.#ask('POST', '/server-renewals', ServerSignInDone, body, RENEWAL_TIMEOUT_MS);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      return { refused: error.details?.['reason'] === 'refused', message: error.message };
    }
  }

  async serverTools(
    harness: HarnessKind,
    server: RemoteServer,
    credential: string | null,
  ): Promise<ServerTool[]> {
    const body: ServerToolsRequest = { harness, server, credential };
    return (await this.#ask('POST', '/server-tools', ServerTools, body)).tools;
  }

  /** How much of a plan is used. Unlike the others it throws `LimitsUnavailableError`. */
  async limits(harness: HarnessKind, login: string): Promise<PlanLimits> {
    let answer: unknown;
    try {
      const body: LimitsServiceRequest = { harness, login };
      const response = await this.#call('POST', '/limits', body, LIMITS_TIMEOUT_MS);
      answer = await response.json();
    } catch {
      throw new LimitsUnavailableError('unavailable', 'the sign-in service did not answer');
    }
    const problem = LimitsServiceProblem.safeParse(answer).data;
    if (problem) throw new LimitsUnavailableError(problem.limits, 'the program of the vendor gave no limits');
    const limits = PlanLimits.safeParse(answer).data;
    if (!limits) throw new LimitsUnavailableError('unavailable', 'the sign-in service gave no limits');
    return limits;
  }

  async #ask<Schema extends z.ZodType>(
    method: string,
    path: string,
    schema: Schema,
    body: object,
    timeoutMs?: number,
  ): Promise<z.output<Schema>> {
    let answer: unknown;
    let ok: boolean;
    try {
      const response = await this.#call(method, path, body, timeoutMs);
      ok = response.ok;
      answer = await response.json();
    } catch {
      throw signInFailed('unavailable', 'signing in is not possible at the moment; try again later');
    }
    const problem = ok ? undefined : SignInServiceProblem.safeParse(answer).data;
    if (problem) throw signInFailed(problem.problem, problem.message);
    const step = ok ? schema.safeParse(answer).data : undefined;
    if (step === undefined) throw signInFailed('failed', 'the sign-in did not work; start again');
    return step;
  }

  #call(method: string, path: string, body?: object, timeoutMs = TIMEOUT_MS): Promise<Response> {
    const { YOKE_SIGN_IN_URL: url, YOKE_SIGN_IN_TOKEN: token } = this.#config;
    if (url === undefined || token === undefined) return Promise.reject(new Error('there is no service'));
    return fetch(new URL(path, url), {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  }
}
