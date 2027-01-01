import { checkPublicUrl } from '@yoke/config';
import { createOutboundFetch } from '@yoke/config/outbound';
import type {
  HarnessKind,
  RemoteServer,
  ServerRenewal,
  ServerTool,
  ServerToolsRequest,
} from '@yoke/contracts';
import {
  getHarnessAdapter,
  type ServerSignInOptions,
  type ServerSignIns,
  SignInError,
} from '@yoke/harness-adapters';
import { makeHome, wipe } from './home.ts';
import { OutboundProxy } from './proxy.ts';
import type { Waiting } from './sign-ins.ts';

/** Each is a program of the vendor for a second or a few. */
const MAX_RUNNING = 8;
const TIMEOUT_MS = 20_000;
const MAX_RESPONSE = 1024 * 1024;

export interface ServerProgramsOptions {
  /** Programs to run instead of the vendors'. For tests. */
  commands?: Partial<Record<HarnessKind, readonly string[]>>;
  directory?: string;
  stepTimeoutMs?: number;
  /** Whether servers may be at private addresses and without TLS. */
  allowPrivate?: boolean;
}

/**
 * Runs the vendors' programs with one MCP server and nothing else in their configuration (ADR 0053): to sign
 * somebody in to it, to renew a sign-in, and to list its tools.
 */
export class ServerPrograms {
  readonly #options: ServerProgramsOptions;
  #proxy: Promise<OutboundProxy> | undefined;
  #running = 0;

  constructor(options: ServerProgramsOptions = {}) {
    this.#options = options;
  }

  /** In the home of a sign-in that waits. */
  async begin(harness: HarnessKind, server: RemoteServer, home: string): Promise<Waiting<string, string>> {
    this.#checkAddress(server);
    const started = await this.#of(harness).start(server, await this.#optionsFor(harness, home));
    return {
      authorizationUrl: started.authorizationUrl,
      waitsMs: started.waitsMs,
      answer: async (returnAddress) => ({ step: await started.finish(returnAddress), isOver: true }),
      end: () => started.end(),
    };
  }

  async renew({ harness, server, credential }: ServerRenewal): Promise<string> {
    this.#checkAddress(server);
    return this.#run(harness, (signIns, options) => signIns.renew(server, credential, options));
  }

  async tools({ harness, server, credential }: ServerToolsRequest): Promise<ServerTool[]> {
    this.#checkAddress(server);
    return this.#run(harness, (signIns, options) => signIns.tools(server, credential, options));
  }

  async #run<T>(
    harness: HarnessKind,
    work: (signIns: ServerSignIns, options: ServerSignInOptions) => Promise<T>,
  ): Promise<T> {
    const signIns = this.#of(harness);
    if (this.#running >= MAX_RUNNING) {
      throw new SignInError('unavailable', 'too much is going on at the moment; try again later');
    }
    this.#running += 1;
    try {
      const home = await makeHome(this.#options.directory);
      try {
        return await work(signIns, await this.#optionsFor(harness, home));
      } finally {
        await wipe(home);
      }
    } finally {
      this.#running -= 1;
    }
  }

  /** The proxy looks at it too, but not every program asks a proxy about addresses of its own machine. */
  #checkAddress({ url }: RemoteServer): void {
    if (this.#options.allowPrivate) return;
    const refused = new SignInError(
      'unavailable',
      'this installation does not allow the address of the server',
    );
    const address = new URL(url);
    if (address.hostname === 'localhost') throw refused;
    try {
      checkPublicUrl(address);
    } catch {
      throw refused;
    }
  }

  #of(harness: HarnessKind): ServerSignIns {
    const { serverSignIns } = getHarnessAdapter(harness);
    if (serverSignIns) return serverSignIns;
    throw new SignInError('unavailable', `the ${harness} harness cannot connect to a server itself`);
  }

  async #optionsFor(harness: HarnessKind, home: string): Promise<ServerSignInOptions> {
    const { commands, stepTimeoutMs, allowPrivate = false } = this.#options;
    this.#proxy ??= OutboundProxy.start(allowPrivate);
    return {
      home,
      command: commands?.[harness],
      proxy: (await this.#proxy).url,
      fetch: createOutboundFetch({ allowPrivate, timeoutMs: TIMEOUT_MS, maxResponseBytes: MAX_RESPONSE }),
      ...(stepTimeoutMs !== undefined && { stepTimeoutMs }),
    };
  }

  async close(): Promise<void> {
    await (await this.#proxy)?.close();
  }
}
