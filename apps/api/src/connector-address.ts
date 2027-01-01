import type { ConnectorAddressKind } from '@yoke/contracts';
import { answersAnybody, discover, OAuthError, oauthOptions } from '@yoke/oauth';

const CHECK_MS = 10_000;

/** As the address tells anybody who asks. Registers nothing there. Open no transaction while it asks. */
export async function addressKindOf(url: string, allowPrivate: boolean): Promise<ConnectorAddressKind> {
  const options = oauthOptions({ allowPrivate, deadlineMs: CHECK_MS });
  try {
    if (await answersAnybody(url, options)) return 'open';
    const { server } = await discover(url, options);
    return server.registrationEndpoint === null ? 'own_application' : 'sign_in';
  } catch (error) {
    if (!(error instanceof OAuthError)) throw error;
    return error.failure === 'unreachable' ? 'unreachable' : 'unknown';
  }
}
