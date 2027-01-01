import { stripVTControlCharacters } from 'node:util';
import { SignInError } from '../sign-in.ts';

const NAME = 'Claude Code';
const unavailable = (message: string) => new SignInError('unavailable', message);

/**
 * Why `claude mcp login` gave no address to sign in at. In fixed words: its own can have an address with a
 * code in it. `isBlocked`: this installation refused a connection of this program, which looks to the
 * program like a refusal of the server.
 */
export function startFailure(output: string, { isBlocked }: { isBlocked: boolean }): SignInError {
  const text = stripVTControlCharacters(output);
  if (isBlocked) {
    return new SignInError('refused', 'this installation does not allow connections to the address');
  }
  if (/does not support dynamic client registration/i.test(text)) {
    return new SignInError(
      'client_required',
      'the server lets no program register itself; it needs the client ID of an OAuth application of your own',
    );
  }
  const [, status] = /registration rejected \(HTTP (\d{3})\)/i.exec(text) ?? [];
  if (status === '404') return unavailable('there is no OAuth sign-in at the address');
  if (status !== undefined) {
    const why = `the server refused to register ${NAME} (HTTP status ${status})`;
    return new SignInError('refused', `${why}; it may take an OAuth application of your own`);
  }
  if (/callback port \d+ is already in use/i.test(text)) {
    return unavailable(
      'somebody else is signing in with the same callback port; try again in five minutes, or use another port',
    );
  }
  if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|timed? ?out|unable to connect/i.test(text)) {
    return unavailable('the server cannot be reached');
  }
  return unavailable(`${NAME} could not start the sign-in, and does not say why in a way that is known here`);
}

/** Why there is no sign-in after the address was given to it. */
export function finishFailure(output: string, returnAddress: string): SignInError {
  const text = stripVTControlCharacters(output);
  if (/\b(?:invalid|unauthorized)_client\b/.test(text)) {
    const why = 'the server did not accept the client ID, or its client secret is missing or wrong';
    return new SignInError('client_required', why);
  }
  return new URL(returnAddress).searchParams.has('error')
    ? new SignInError('refused', 'the server did not let you in')
    : new SignInError(
        'code_refused',
        'the address was not accepted; it works once, and only for this sign-in',
      );
}
