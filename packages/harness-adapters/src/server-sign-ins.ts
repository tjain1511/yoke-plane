import type { MachineSignIn, RemoteServer, ServerOAuth, ServerTool } from '@yoke/contracts';
import { SignInError, type SignInOptions } from './sign-in.ts';
import type { VendorFetch } from './vendor-limits.ts';

/**
 * Signing in to an MCP server that only admits the vendor's own program, with that program (ADR 0053). What
 * it keeps of a sign-in is a credential here: a text that only the adapter reads, for one server, and never
 * with the login of the harness in it.
 */
export interface ServerSignIns {
  /** In the sign-in service. Throws `SignInError`. */
  start(server: RemoteServer, options: ServerSignInOptions, oauth?: ServerOAuth): Promise<ServerSignIn>;
  /**
   * The same. Returns what the program keeps after it has renewed the access. Throws `SignInError`, with
   * `refused` when the server does not renew it any more. Never ask twice with the same credential.
   */
  renew(server: RemoteServer, credential: string, options: ServerSignInOptions): Promise<string>;
  /** The same. What the program finds there. Null: without a sign-in. Throws `SignInError`. */
  tools(server: RemoteServer, credential: string | null, options: ServerSignInOptions): Promise<ServerTool[]>;
  /** In the control plane. The path of the redirect address, where it is not `/callback`. */
  callbackPath?(server: RemoteServer): string;
  /** In the control plane. When the access ends. Null: not known. */
  expiresAt(credential: string): Date | null;
  /** In the control plane. Without what renews the access, which no machine gets. */
  forMachine(credential: string): string;
  /** What of it must never be shown. Its other parts are names and addresses. */
  secrets(credential: string): string[];
  /** As which client the program signed in, whoever registered it. Null: nobody can say. */
  clientOf(credential: string): ServerOAuth['client'];
  /** In the control plane. For sign-ins that somebody made by hand on a machine. */
  onMachine: MachineSignInReader;
}

export interface ServerSignInOptions extends SignInOptions {
  /** Every connection that the vendor's program makes goes through this HTTP proxy. */
  proxy?: string | undefined;
  /** Whether that proxy refused one of them. */
  isBlocked?: (() => boolean) | undefined;
  /** For a harness that has no program and connects by itself. */
  fetch?: VendorFetch | undefined;
}

export interface ServerSignIn {
  /** Where the person signs in, in their own browser. */
  readonly authorizationUrl: string;
  /** How long the program waits for the answer, from now. */
  readonly waitsMs: number;
  /** Takes the address at which the browser ended. Returns the credential. Throws `SignInError`. */
  finish(returnAddress: string): Promise<string>;
  /** Ends the program, whatever it does. Safe to repeat. */
  end(): Promise<void>;
}

/**
 * Somebody is going to type a password there, and a server that a tenant entered chose it. Only one of this
 * network may do without TLS.
 */
export function checkAuthorizationUrl(server: RemoteServer, address: string): string {
  const url = URL.parse(address);
  const isPlain = url?.protocol === 'http:' && server.url.startsWith('http:');
  if (url && (url.protocol === 'https:' || isPlain)) return url.href;
  throw new SignInError('failed', 'the server gave no safe address to sign in at');
}

/** A sign-in on a machine. `key` is how the program tells its sign-ins apart. */
export interface FoundSignIn extends MachineSignIn {
  key: string;
}

/**
 * Reads the sign-ins that the program keeps on a machine, with commands for a shell in the directory of the
 * session. What they print comes from a machine, where everything can be forged.
 */
export interface MachineSignInReader {
  /** Prints no credential. */
  list: string;
  /** Also those that cannot be kept, which say why. */
  parseList(output: string): FoundSignIn[];
  /** Prints the credential of this one and of no other. */
  take(signIn: FoundSignIn): string;
  /**
   * The credential for a connector with `name` at the same address. Undefined when there is none, or none
   * that could be renewed.
   */
  parseTaken(output: string, signIn: FoundSignIn, name: string): string | undefined;
}
