import { z } from 'zod';

/** `sign_in_again`: the sign-in ended at the server and could not be renewed. Calls are refused. */
export const ConnectorSignInStatus = z.enum(['signed_out', 'signed_in', 'sign_in_again']);
export type ConnectorSignInStatus = z.infer<typeof ConnectorSignInStatus>;
