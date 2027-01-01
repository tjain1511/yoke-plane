import { z } from 'zod';
import { HarnessKind, Id, Timestamp, UserRef } from './common.ts';
import { CredentialView } from './providers.ts';
import { LimitHit, LimitWindow } from './turn-usage.ts';

/** How a harness can be signed in (ADR 0008). */
export const HarnessAuthMode = z.enum(['api_key', 'subscription_stored', 'subscription_in_session']);
export type HarnessAuthMode = z.infer<typeof HarnessAuthMode>;

/** The modes with a credential to store. */
export const HarnessAccountMode = HarnessAuthMode.exclude(['subscription_in_session']);
export type HarnessAccountMode = z.infer<typeof HarnessAccountMode>;

/** `organization`: every member may use it. `personal`: only the user who added it. */
export const HarnessAccountScope = z.enum(['organization', 'personal']);
export type HarnessAccountScope = z.infer<typeof HarnessAccountScope>;

/** Why an account rests: its key was refused, or its vendor asked for fewer requests. */
export const CoolingReason = z.enum(['authentication', 'rate_limit']);
export type CoolingReason = z.infer<typeof CoolingReason>;

/** A stored login for one harness, without the credential. */
export const HarnessAccountView = z.object({
  id: Id,
  harness: HarnessKind,
  mode: HarnessAccountMode,
  label: z.string(),
  scope: HarnessAccountScope,
  /** Lists contain active accounts only. */
  status: z.enum(['active', 'revoked']),
  createdAt: Timestamp,
  credential: CredentialView,
  /** Pools do not give it to new sessions until then. Null: it does not rest. Only shared ones do. */
  rest: z.object({ until: Timestamp, reason: CoolingReason }).nullable(),
});
export type HarnessAccountView = z.infer<typeof HarnessAccountView>;

/**
 * What to send, by mode and harness. White space around it is removed.
 *
 * - `api_key`: the key of Anthropic (`claude-code`), OpenAI (`codex`) or Gemini (`antigravity`).
 * - `subscription_stored`, personal accounts only:
 *   - `claude-code`: the token that `claude setup-token` prints.
 *   - `codex`: the whole content of `~/.codex/auth.json`, after `codex login`.
 *   - `antigravity`: the whole content of
 *     `~/.gemini/antigravity-cli/antigravity-oauth-token-unified`.
 */
const HarnessCredential = z.string().trim().min(1).max(100_000);

export const CreateHarnessAccount = z.strictObject({
  harness: HarnessKind,
  mode: HarnessAccountMode,
  /** Unique among the owner's accounts for the harness. */
  label: z.string().trim().min(1).max(120),
  scope: HarnessAccountScope,
  credential: HarnessCredential,
});
export type CreateHarnessAccount = z.infer<typeof CreateHarnessAccount>;

/** Replaces the credential. The next turn of every session with the account uses the new one. */
export const RotateHarnessAccount = z.strictObject({ credential: HarnessCredential });
export type RotateHarnessAccount = z.infer<typeof RotateHarnessAccount>;

/** Why signing in to a vendor did not work. */
export const HarnessSignInProblem = z.enum([
  /** This installation cannot sign in for this harness, or could not reach the vendor. */
  'unavailable',
  /** The code was mistyped, used before, or is of another sign-in. */
  'code_refused',
  /** The vendor does not let this person use the harness. The message has its words. */
  'refused',
  /** It took too long, was cancelled, or belongs to somebody else. */
  'expired',
  /** Signed in as somebody other than before. */
  'wrong_account',
  /** A server that registers nobody: it needs a client of one's own, or did not accept the one it got. */
  'client_required',
  'failed',
]);
export type HarnessSignInProblem = z.infer<typeof HarnessSignInProblem>;

/**
 * Connects a subscription by signing in at its vendor. The account is always personal. With `accountId`
 * the login of an account is replaced, which has to be one of the same person at the vendor.
 */
export const StartHarnessSignIn = z.union([
  z.strictObject({ harness: HarnessKind, label: CreateHarnessAccount.shape.label }),
  z.strictObject({ accountId: Id }),
]);
export type StartHarnessSignIn = z.infer<typeof StartHarnessSignIn>;

export const HarnessSignInStart = z.object({
  id: Id,
  /** A page of the vendor. After signing in there it shows a code. */
  authorizationUrl: z.url({ protocol: /^https$/ }),
  expiresAt: Timestamp,
});
export type HarnessSignInStart = z.infer<typeof HarnessSignInStart>;

/** What the person gives: the code (or the address of the page that shows it), then maybe a plan. */
export const HarnessSignInAnswer = z.union([
  z.strictObject({
    code: z
      .string()
      .trim()
      .min(1)
      .max(4_096)
      .regex(/^[\x21-\x7e]+$/, 'must be one word, without spaces'),
  }),
  /** The position in `plans`, from 0. */
  z.strictObject({ plan: z.number().int().min(0).max(50) }),
]);
export type HarnessSignInAnswer = z.infer<typeof HarnessSignInAnswer>;

const ChoosePlan = z.object({
  step: z.literal('choose_plan'),
  /** Who signed in, as the vendor says. */
  email: z.string().nullable(),
  plans: z.array(z.string()).min(1),
});
export const HarnessSignInStep = z.discriminatedUnion('step', [
  ChoosePlan,
  z.object({ step: z.literal('done'), email: z.string().nullable(), account: HarnessAccountView }),
]);
export type HarnessSignInStep = z.infer<typeof HarnessSignInStep>;

// The rest is between the api and the sign-in service (ADR 0032). It never reaches a browser.

export const SignInServiceStart = z.strictObject({ harness: HarnessKind });
export const SignInServiceStarted = HarnessSignInStart.omit({ id: true });
export type SignInServiceStarted = z.infer<typeof SignInServiceStarted>;
export const SignInServiceStep = z.discriminatedUnion('step', [
  ChoosePlan,
  /** `credential` is what a turn needs, in the form of `HarnessCredential`. */
  z.object({ step: z.literal('done'), email: z.string().nullable(), credential: HarnessCredential }),
]);
export type SignInServiceStep = z.infer<typeof SignInServiceStep>;
export const SignInServiceProblem = z.object({ problem: HarnessSignInProblem, message: z.string() });
export type SignInServiceProblem = z.infer<typeof SignInServiceProblem>;

/** Answered with `PlanLimits`, or with 422 and `LimitsServiceProblem`. */
export const LimitsServiceRequest = z.strictObject({ harness: HarnessKind, login: HarnessCredential });
export type LimitsServiceRequest = z.infer<typeof LimitsServiceRequest>;
export const LimitsServiceProblem = z.object({ limits: z.enum(['login_refused', 'unavailable']) });
export type LimitsServiceProblem = z.infer<typeof LimitsServiceProblem>;

/** One harness of this installation, as the caller can use it. */
export const HarnessView = z.object({
  kind: HarnessKind,
  /** Whether sessions can be created with it. */
  enabled: z.boolean(),
  /** Whether a session needs one of `accounts`. */
  requiresAccount: z.boolean(),
  /** Whether a subscription can be connected by signing in at the vendor, with `StartHarnessSignIn`. */
  signIn: z.boolean(),
  /** Whether it can ask for approval while a turn runs. Without that, `ask` rules deny. */
  liveApproval: z.boolean(),
  authModes: z.array(
    z.object({
      mode: HarnessAuthMode,
      enabled: z.boolean(),
      /** Why it is not enabled. */
      reason: z.string().nullable(),
    }),
  ),
  /** In order of preference: a session that names none gets the first. */
  accounts: z.array(HarnessAccountView.pick({ id: true, label: true, scope: true, mode: true })),
});
export type HarnessView = z.infer<typeof HarnessView>;

/** `all`: also other people's personal accounts. Needs the `usage.read` permission. */
export const AccountLimitsQuery = z.strictObject({ owner: z.enum(['me', 'all']).default('me') });
export type AccountLimitsQuery = z.infer<typeof AccountLimitsQuery>;

/** `turn`: a harness reported it during a turn. `live`: the vendor was asked. */
export const LimitSource = z.enum(['turn', 'live']);
export type LimitSource = z.infer<typeof LimitSource>;

/**
 * How much of its plan a subscription has used, as last reported by a turn or by the vendor. It is as old
 * as `observedAt`: use outside of Yoke Plane shows with the next turn or the next refresh.
 */
export const AccountLimits = z.object({
  account: HarnessAccountView.pick({ id: true, harness: true, label: true, scope: true }),
  /** Whose it is. Null for an account of the organization. */
  owner: UserRef.nullable(),
  /** The vendor's word for the plan, for example `plus`. */
  plan: z.string().nullable(),
  /** Empty when the harness reported none. Each has its own age. */
  windows: z.array(LimitWindow.extend({ observedAt: Timestamp })),
  /** The newest of them. Null: never. */
  observedAt: Timestamp.nullable(),
  /** Where the newest came from. Null: there is none. */
  source: LimitSource.nullable(),
  /** The last turn that a limit ended. */
  lastHit: LimitHit.extend({ at: Timestamp, turnId: Id }).nullable(),
  /**
   * Tokens of turns that ended in the last `minutes`, counted by Yoke Plane and not by the vendor: they
   * say nothing about how much is left. Only for accounts without `windows`.
   */
  counted: z.array(z.object({ minutes: z.number().int().positive(), tokens: z.number().int().min(0) })),
});
export type AccountLimits = z.infer<typeof AccountLimits>;

/**
 * What came of asking a vendor:
 *
 * - `live`: `limits` is its answer, at most a minute old.
 * - `turned_off`: the setting `usage.liveLimits` or the rules for stored logins do not allow it.
 * - `unsupported`: the login that is stored for this harness cannot read them.
 * - `login_refused`: the vendor did not accept the login.
 * - `unavailable`: no usable answer.
 */
export const LiveLimitsOutcome = z.enum([
  'live',
  'turned_off',
  'unsupported',
  'login_refused',
  'unavailable',
]);
export type LiveLimitsOutcome = z.infer<typeof LiveLimitsOutcome>;

/** The newest that is known, whatever came of asking. */
export const RefreshedLimits = z.object({ outcome: LiveLimitsOutcome, limits: AccountLimits });
export type RefreshedLimits = z.infer<typeof RefreshedLimits>;
