/** `fetch` that does not follow redirects, and that limits the time and the size of an answer. */
export type VendorFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface ReadLimitsOptions {
  /** An empty directory that only this uses. The caller deletes it afterwards. */
  home: string;
  /** The program and leading arguments to run instead of the vendor's binary. For tests. */
  command?: readonly string[] | undefined;
  /** Where PATH is taken from. Nothing else is read from it. */
  baseEnv?: Readonly<Record<string, string | undefined>>;
  timeoutMs?: number;
}

/** Why a vendor did not say how much of a plan is used. Never contains the login or the answer. */
export class LimitsUnavailableError extends Error {
  override readonly name = 'LimitsUnavailableError';
  readonly reason: 'login_refused' | 'unavailable';
  constructor(reason: LimitsUnavailableError['reason'], message: string) {
    super(message);
    this.reason = reason;
  }
}

/** What a vendor answers to a GET. */
export async function askVendor(
  fetch: VendorFetch,
  url: string,
  headers: Record<string, string>,
): Promise<unknown> {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'manual',
    headers: { accept: 'application/json', 'user-agent': 'yoke-plane', ...headers },
  });
  const isJson = /^application\/json\b/i.test(response.headers.get('content-type') ?? '');
  const status = `status ${String(response.status)}`;
  // A 403 that is a page comes from what stands before the vendor's API and says nothing about the login.
  if (response.status === 401 || (response.status === 403 && isJson)) {
    throw new LimitsUnavailableError('login_refused', status);
  }
  if (!response.ok || !isJson) throw new LimitsUnavailableError('unavailable', status);
  try {
    return await response.json();
  } catch {
    throw new LimitsUnavailableError('unavailable', 'the answer is not JSON');
  }
}
