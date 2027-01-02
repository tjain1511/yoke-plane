import {
  connectorDefaults,
  connectorEnv,
  databaseEnv,
  listenPort,
  loadEnv,
  machineEnv,
  port,
  serviceEnv,
} from '@yoke/config';
import { metricsEnv } from '@yoke/config/metrics';
import { HarnessKind, SETTING_VALUES, ToolRule } from '@yoke/contracts';
import { SETTINGS, type SessionSettingKey } from '@yoke/domain';
import { checkSecretsEnv, secretsEnv } from '@yoke/secrets';
import { isIP } from 'node:net';
import { z } from 'zod';

const seconds = z.coerce.number().int().positive();
/** A number within the limits of a setting. */
const setting = (key: (SessionSettingKey & `session.${string}`) | 'restore.budgetChars') =>
  z.coerce.number().pipe(SETTING_VALUES[key]).default(SETTINGS[key].default);

/** A variable that holds JSON. The error never repeats the value. */
const json = <Schema extends z.ZodType>(schema: Schema) =>
  z
    .string()
    .transform((text, context): unknown => {
      try {
        return JSON.parse(text);
      } catch {
        context.addIssue('must be valid JSON');
        return z.NEVER;
      }
    })
    .pipe(schema);

const httpUrl = z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' });

const ApiEnv = serviceEnv
  .extend({
    ...databaseEnv.shape,
    ...secretsEnv.shape,
    ...metricsEnv.shape,
    ...connectorEnv.shape,
    ...machineEnv.shape,
    PORT: port.default(8080),
    /** Anything but `development` turns on secure cookies and refuses development-only features. */
    YOKE_ENV: z.enum(['development', 'production']).default('production'),
    /** Where browsers reach the product. The identity provider must allow `<this>/auth/callback`. */
    YOKE_PUBLIC_URL: httpUrl,
    /** Signs the sign-in cookie and derives CSRF tokens. */
    YOKE_SESSION_SECRET: z.string().min(32),
    /** The connector gateway as session machines reach it. */
    YOKE_GATEWAY_URL: httpUrl,
    /** The gateway as this process reaches it, when that differs. */
    YOKE_GATEWAY_INTERNAL_URL: httpUrl.optional(),
    YOKE_WEB_SESSION_TTL_SECONDS: seconds.default(43_200),
    /**
     * Where session machines reach this very process, not just any replica: they dial it with the
     * bytes of terminals and ports (ADR 0018). Without it they dial the control plane's address, which
     * is right when there is one replica.
     */
    YOKE_API_INSTANCE_URL: httpUrl.optional(),
    /**
     * Where pages of session machines are shown (ADR 0024): each at a name of its own below this one,
     * which all have to lead to the api. Never the product's own address, because agents write these
     * pages. Without it there are no pages.
     */
    YOKE_PORTS_URL: httpUrl.optional(),
    /**
     * Where people's SSH programs reach this process, for example `ssh://yoke.example.com:2222` (ADR 0039).
     * Without it there is no SSH.
     */
    YOKE_SSH_URL: z
      .url({ protocol: /^ssh$/, error: 'must be an ssh:// URL' })
      .refine((url) => /^ssh:\/\/[^/@]+$/.test(url), 'must be only a host and a port')
      .optional(),
    /** Where this process listens for SSH, when there is a `YOKE_SSH_URL`. */
    YOKE_SSH_PORT: listenPort.default(2222),
    /** Ends a terminal or port connection that carried nothing in either direction for this long. */
    YOKE_ACCESS_IDLE_TIMEOUT_SECONDS: seconds.default(1_800),

    /** The issuer as browsers and ID tokens name it. */
    OIDC_ISSUER: httpUrl,
    /** The same issuer as this process reaches it, when that differs. */
    OIDC_INTERNAL_URL: httpUrl.optional(),
    OIDC_CLIENT_ID: z.string().min(1),
    OIDC_CLIENT_SECRET: z.string().min(1),

    // The platform's values of four settings, until a platform administrator sets others.
    YOKE_IDLE_TIMEOUT_SECONDS: setting('session.idleTimeoutSeconds'),
    YOKE_MAX_LIFETIME_SECONDS: setting('session.maxLifetimeSeconds'),
    YOKE_APPROVAL_TIMEOUT_SECONDS: setting('session.approvalTimeoutSeconds'),
    YOKE_RESTORE_BUDGET_CHARS: setting('restore.budgetChars'),
    /** Requests a minute with one API token, and with all tokens of one organization. */
    YOKE_API_TOKEN_RATE_PER_MINUTE: z.coerce.number().int().min(1).default(300),
    YOKE_API_ORGANIZATION_RATE_PER_MINUTE: z.coerce.number().int().min(1).default(1_200),

    /**
     * Harnesses that sessions may use, separated by commas. In development `fake`, otherwise none.
     * The platform's value of a setting: organizations can only narrow it.
     */
    YOKE_ENABLED_HARNESSES: z
      .string()
      .transform((names) => names.split(',').map((name) => name.trim()))
      .pipe(z.array(HarnessKind))
      .optional(),
    /**
     * Whether users may store the login of a subscription. Vendors restrict this (ADR 0008), so it is
     * on by default in development only. Organizations can turn it off for themselves.
     */
    YOKE_ALLOW_STORED_SUBSCRIPTIONS: z.stringbool().optional(),

    /**
     * The service that runs the sign-in programs of vendors (ADR 0032), and what this process says to it
     * who it is. Without both, people paste the login of a subscription instead of signing in.
     */
    YOKE_SIGN_IN_URL: httpUrl.optional(),
    YOKE_SIGN_IN_TOKEN: z.string().min(16).optional(),

    /**
     * Who may change the settings of the whole deployment: email addresses, separated by commas.
     * Checked on every request. The identity provider has to verify addresses.
     */
    YOKE_PLATFORM_ADMINS: z
      .string()
      .default('')
      .transform((list) =>
        list
          .split(',')
          .map((email) => email.trim().toLowerCase())
          .filter((email) => email !== ''),
      )
      .pipe(z.array(z.email())),

    /**
     * Whether secret sources may have http:// and private addresses. A Vault often has one. Only
     * admins add sources, but this lets them send requests into the api's network. By default in
     * development only.
     */
    YOKE_ALLOW_PRIVATE_SECRET_SOURCES: z.stringbool().optional(),
    /** Instead of the public address of AWS STS, for example an endpoint inside a VPC. */
    YOKE_STS_ENDPOINT: httpUrl.optional(),
    /** Instead of the public addresses of AWS IAM Identity Center, sign-in and portal. */
    YOKE_AWS_SSO_ENDPOINT: httpUrl.optional(),

    /**
     * The GitHub App with which people connect their accounts, unless their organization entered its
     * own. All three or none.
     */
    YOKE_GITHUB_APP_SLUG: z.string().min(1).optional(),
    YOKE_GITHUB_APP_CLIENT_ID: z.string().min(1).optional(),
    YOKE_GITHUB_APP_CLIENT_SECRET: z.string().min(1).optional(),
    /** A GitHub Enterprise Server instead of github.com, as browsers and session machines reach it. */
    YOKE_GITHUB_URL: httpUrl.optional(),
    /** Its API, as this process reaches it. By default `<YOKE_GITHUB_URL>/api/v3`. */
    YOKE_GITHUB_API_URL: httpUrl.optional(),
    /** A self-managed GitLab instead of gitlab.com, as browsers and session machines reach it. */
    YOKE_GITLAB_URL: httpUrl.optional(),
    /** Its API, as this process reaches it. By default `<YOKE_GITLAB_URL>/api/v4`. */
    YOKE_GITLAB_API_URL: httpUrl.optional(),

    /** Development only: replaces the setting `tools.builtinEffect`. */
    YOKE_DEV_TOOL_RULES: json(z.array(ToolRule)).optional(),
    /** Development only: environment given to every turn. */
    YOKE_DEV_TURN_ENV: json(z.record(z.string(), z.string())).optional(),
  })
  .superRefine((env, context) => {
    checkSecretsEnv(env, context);
    if (env.YOKE_PORTS_URL !== undefined) {
      const pages = new URL(env.YOKE_PORTS_URL);
      const [ours, theirs] = [new URL(env.YOKE_PUBLIC_URL).hostname, pages.hostname];
      const problem =
        pages.href !== `${pages.origin}/`
          ? 'must not have a path'
          : isIP(theirs.replace(/^\[|\]$/g, '')) !== 0
            ? 'must be a name, because pages get names below it'
            : ours === theirs || ours.endsWith(`.${theirs}`) || theirs.endsWith(`.${ours}`)
              ? 'must not share the name of YOKE_PUBLIC_URL'
              : undefined;
      if (problem) context.addIssue({ code: 'custom', path: ['YOKE_PORTS_URL'], message: problem });
    }
    const app = [
      'YOKE_GITHUB_APP_SLUG',
      'YOKE_GITHUB_APP_CLIENT_ID',
      'YOKE_GITHUB_APP_CLIENT_SECRET',
    ] as const;
    const missing = app.filter((name) => env[name] === undefined);
    if (missing.length < app.length) {
      for (const name of missing) {
        context.addIssue({
          code: 'custom',
          path: [name],
          message: 'needed with the others of the GitHub App',
        });
      }
    }
    if ((env.YOKE_SIGN_IN_URL === undefined) !== (env.YOKE_SIGN_IN_TOKEN === undefined)) {
      const name = env.YOKE_SIGN_IN_URL === undefined ? 'YOKE_SIGN_IN_URL' : 'YOKE_SIGN_IN_TOKEN';
      context.addIssue({ code: 'custom', path: [name], message: 'needed with the other of the sign-in' });
    }
    if (env.YOKE_ENV === 'development') return;
    for (const name of ['YOKE_DEV_TOOL_RULES', 'YOKE_DEV_TURN_ENV'] as const) {
      if (env[name] !== undefined) {
        context.addIssue({ code: 'custom', path: [name], message: 'only allowed with YOKE_ENV=development' });
      }
    }
  })
  .transform((env) => {
    const development = env.YOKE_ENV === 'development';
    const harnesses: readonly HarnessKind[] = env.YOKE_ENABLED_HARNESSES ?? (development ? ['fake'] : []);
    return {
      ...env,
      ...connectorDefaults(env),
      YOKE_ENABLED_HARNESSES: harnesses,
      YOKE_ALLOW_STORED_SUBSCRIPTIONS: env.YOKE_ALLOW_STORED_SUBSCRIPTIONS ?? development,
      YOKE_ALLOW_PRIVATE_SECRET_SOURCES: env.YOKE_ALLOW_PRIVATE_SECRET_SOURCES ?? development,
    };
  });
export type ApiConfig = z.output<typeof ApiEnv>;

export const loadConfig = (env?: NodeJS.ProcessEnv): ApiConfig => loadEnv(ApiEnv, env);

/** Every address of this installation that programs in session machines dial. */
export const machineAddresses = (
  config: Pick<ApiConfig, 'YOKE_CONTROL_PLANE_URL' | 'YOKE_GATEWAY_URL' | 'YOKE_API_INSTANCE_URL'>,
): Record<string, string> => ({
  YOKE_CONTROL_PLANE_URL: config.YOKE_CONTROL_PLANE_URL,
  YOKE_GATEWAY_URL: config.YOKE_GATEWAY_URL,
  ...(config.YOKE_API_INSTANCE_URL !== undefined && { YOKE_API_INSTANCE_URL: config.YOKE_API_INSTANCE_URL }),
});
