import { ErrorEnvelope, type Role } from '@yoke/contracts';
import { Browser, post } from './browser.ts';
import { ORG } from './conversation.ts';

/** In deploy/dex/config.yaml, each for one scenario file, so that nothing another file does reaches them. */
export type Newcomer = 'compaction' | 'deletion' | 'deletion2' | 'connectors';

/** Invites somebody as an admin does, and signs them in, which makes them a member. */
export async function join(admin: Browser, name: Newcomer, role: Role = 'member'): Promise<Browser> {
  const email = `${name}@example.test`;
  const { status, body } = await admin.call(`${ORG}/invitations`, post({ email, role }));
  // On a stack that is used again they are there already.
  if (status >= 400 && ErrorEnvelope.parse(body).error.code !== 'conflict') {
    throw new Error(`${email} could not be invited: ${JSON.stringify(body)}`);
  }
  return Browser.signInAs(email, 'password');
}
