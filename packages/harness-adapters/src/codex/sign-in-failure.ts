import { SignInError } from '../sign-in.ts';

const unavailable = (message: string) => new SignInError('unavailable', message);

/** Whether the server did not accept the client, which nothing but another one changes. */
export const isClientRefused = (text: string): boolean => /\b(?:invalid|unauthorized)_client\b/.test(text);

/**
 * Why `codex mcp login` gave no address to sign in at. In fixed words: its own can have an address with a code
 * in it. `isBlocked`: this installation refused a connection, which looks to Codex like a refusal of the server.
 */
export function startFailure(output: string, { isBlocked }: { isBlocked: boolean }): SignInError {
  if (isBlocked) {
    return new SignInError('refused', 'this installation does not allow connections to the address');
  }
  if (/dynamic client registration not supported/i.test(output)) {
    return new SignInError(
      'client_required',
      'the server lets no program register itself; it needs the client ID of an OAuth application of your own',
    );
  }
  if (/address (?:already )?in use/i.test(output)) {
    return unavailable(
      'somebody else is signing in with the same callback port; try again in five minutes, or use another port',
    );
  }
  if (/no authorization support/i.test(output)) {
    return unavailable('there is no OAuth sign-in at the address');
  }
  if (/registration failed/i.test(output)) {
    const [status] = /\b[45]\d\d\b/.exec(output.replace(/https?:\/\/\S+/g, '')) ?? [];
    const why = `the server refused to register Codex${status === undefined ? '' : ` (HTTP status ${status})`}`;
    return new SignInError('refused', `${why}; it may take an OAuth application of your own`);
  }
  if (/error sending request|connection refused|timed? ?out|dns error/i.test(output)) {
    return unavailable('the server cannot be reached');
  }
  return unavailable('Codex could not start the sign-in, and does not say why in a way that is known here');
}
