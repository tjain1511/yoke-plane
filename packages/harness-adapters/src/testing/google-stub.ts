import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

export interface GooglePerson {
  email: string;
  plans?: string[];
  /** Why Google does not let them use Antigravity. */
  refusal?: string;
}

/** Stands in for Google's sign-in and Antigravity's account service with its limits, for `fake-agy-login.mjs`. */
export class GoogleStub {
  readonly #server: Server;
  readonly #codes = new Map<string, { challenge: string; person: GooglePerson }>();
  readonly #tokens = new Map<string, GooglePerson>();
  /** How much of its week each plan has left. */
  left = 0.6;
  /** Every code and token it ever gave, to look for them where they must not be. */
  readonly issued: string[] = [];

  private constructor(server: Server) {
    this.#server = server;
  }

  static async start(): Promise<GoogleStub> {
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        const [status, body] = stub.#answer(request.url ?? '', form);
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      });
    });
    const stub = new GoogleStub(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return stub;
  }

  /** The program to run instead of `agy`. */
  get command(): string[] {
    const { port } = this.#server.address() as AddressInfo;
    const script = fileURLToPath(new URL('./fake-agy-login.mjs', import.meta.url));
    return [process.execPath, script, `http://127.0.0.1:${String(port)}`];
  }

  /** What the person does in the browser. Returns the code that the page shows. */
  signIn(authorizationUrl: string, person: GooglePerson): string {
    const challenge = new URL(authorizationUrl).searchParams.get('code_challenge') ?? '';
    const code = this.#issue('4/synthetic-code');
    this.#codes.set(code, { challenge, person });
    return code;
  }

  /** As when the person takes the access back. */
  forgetTokens(): void {
    this.#tokens.clear();
  }

  #issue(prefix: string): string {
    const value = `${prefix}-${randomUUID()}`;
    this.issued.push(value);
    return value;
  }

  #answer(path: string, form: URLSearchParams): [number, object] {
    if (path === '/token') {
      const code = form.get('code') ?? '';
      const grant = this.#codes.get(code);
      this.#codes.delete(code);
      const challenge = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      if (grant?.challenge !== challenge) return [400, { error: 'invalid_grant' }];
      const token = this.#issue('ya29.synthetic-access');
      this.#tokens.set(token, grant.person);
      const refresh = this.#issue('1//synthetic-refresh');
      return [200, { access_token: token, token_type: 'Bearer', refresh_token: refresh }];
    }
    const person = this.#tokens.get(form.get('access_token') ?? '');
    if (!person) return [401, { error: 'unknown token' }];
    if (path === '/usage') return [200, { left: this.left }];
    if (person.refusal !== undefined) return [403, { error: person.refusal }];
    return [200, { email: person.email, plans: person.plans ?? ['Google AI Pro'] }];
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    this.#server.close();
    await once(this.#server, 'close');
  }
}
