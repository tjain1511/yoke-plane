import { ErrorEnvelope, type Role } from '@yoke/contracts';
import { Browser, post } from './browser.ts';
import { ORG } from './conversation.ts';

/** In deploy/dex/config.yaml, each for one scenario file, so that nothing another file does reaches them. */
export type Newcomer =
  'compaction' | 'deletion' | 'deletion2' | 'connectors' | 'repositories' | 'skills' | 'workspace';

/**
 * Invites somebody as an admin does, and signs them in, which makes them a member. Needed by every file that
 * changes what all sessions of a person have, such as a git account or a skill that is on by default: the files run
 * side by side, and the sessions of `member` in the others would get it too.
 */
export async function join(admin: Browser, name: Newcomer, role: Role = 'member'): Promise<Browser> {
  const email = `${name}@example.test`;
  const { status, body } = await admin.call(`${ORG}/invitations`, post({ email, role }));
  // On a stack that is used again they are there already.
  if (status >= 400 && ErrorEnvelope.parse(body).error.code !== 'conflict') {
    throw new Error(`${email} could not be invited: ${JSON.stringify(body)}`);
  }
  return Browser.signInAs(email, 'password');
}
