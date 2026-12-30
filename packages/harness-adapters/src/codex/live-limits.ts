import type { PlanLimits } from '@yoke/contracts';
import { z } from 'zod';
import { askVendor, LimitsUnavailableError, type VendorFetch } from '../vendor-limits.ts';
import { CodexLimits, type Snapshot } from './limits.ts';

/**
 * Where Codex 0.179.0 itself asks for `account/rateLimits/read`. Not documented: the address, the headers
 * and the shape are from its source and from what it sent to a stand-in.
 */
const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';

const Login = z.object({
  tokens: z.object({ access_token: z.string().min(1), account_id: z.string().min(1).nullish() }),
});

const Window = z.object({ used_percent: z.number(), limit_window_seconds: z.number(), reset_at: z.number() });
const Details = z.object({ primary_window: Window.nullish(), secondary_window: Window.nullish() });
const Usage = z.object({
  plan_type: z.string().nullish(),
  rate_limit: Details.nullish(),
  /** Of single models. */
  additional_rate_limits: z
    .array(z.object({ limit_name: z.string(), metered_feature: z.string(), rate_limit: Details.nullish() }))
    .nullish(),
});

const toWindow = (window: z.infer<typeof Window> | null | undefined): Snapshot['primary'] =>
  window && {
    usedPercent: window.used_percent,
    windowDurationMins: window.limit_window_seconds / 60,
    resetsAt: window.reset_at,
  };
const toSnapshot = (details: z.infer<typeof Details> | null | undefined): Snapshot => ({
  primary: toWindow(details?.primary_window),
  secondary: toWindow(details?.secondary_window),
});

/** With the access token as it is. It is never renewed here: that would end the login that turns use. */
export async function readCodexLimits(authJson: string, fetch: VendorFetch): Promise<PlanLimits> {
  const login = Login.safeParse(parseJson(authJson));
  if (!login.success) throw new LimitsUnavailableError('login_refused', 'the login has no ChatGPT tokens');
  const { access_token: token, account_id: accountId } = login.data.tokens;
  const answer = Usage.safeParse(
    await askVendor(fetch, USAGE_URL, {
      authorization: `Bearer ${token}`,
      ...(accountId && { 'chatgpt-account-id': accountId }),
    }),
  );
  if (!answer.success) throw new LimitsUnavailableError('unavailable', 'the answer has another shape');
  const { plan_type: planType, rate_limit: ofPlan, additional_rate_limits: others } = answer.data;
  const limits = new CodexLimits().add(
    { ...toSnapshot(ofPlan), planType },
    ...(others ?? []).map((other) => ({
      ...toSnapshot(other.rate_limit),
      limitId: other.metered_feature,
      limitName: other.limit_name,
    })),
  );
  if (limits.windows.length === 0) throw new LimitsUnavailableError('unavailable', 'the answer has no limit');
  return limits;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
