import type { AccountLimits, LiveLimitsOutcome } from '@yoke/contracts';
import {
  Badge,
  BusyMark,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  RelativeTime,
  StatusText,
} from '@yoke/ui';
import { Gauge } from 'lucide-react';
import { useAccountLimits, useLiveLimits } from '../../api/governance-queries.ts';
import { formatDateTime } from '../../lib/format.ts';
import { useNow } from '../../lib/use-now.ts';
import { Meter } from '../governance/meter.tsx';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { useOrg } from '../shell/org-context.ts';
import { formatTokens } from './amounts.ts';
import { fullestWindow, type Level, levelOf, limitName, stateOf, stillHolds } from './limits.ts';

const percent = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });

interface WindowMeterProps {
  window: AccountLimits['windows'][number];
  now: number;
  /** Whether to say how old it is. */
  dated: boolean;
}

function WindowMeter({ window, now, dated }: WindowMeterProps) {
  const { minutes, scope, usedPercent, resetsAt, observedAt } = window;
  const label = limitName(minutes, scope);
  const state = stateOf(window, now);
  if (state === 'reset') {
    return (
      <div className="grid gap-1">
        <span className="text-sm font-medium">{label}</span>
        <p className="text-xs text-muted-foreground">
          Has reset since it was last seen. How much is used now is not known yet.
        </p>
      </div>
    );
  }
  return (
    <div className="grid gap-1.5">
      <Meter
        label={label}
        value={usedPercent ?? 0}
        limit={usedPercent === null ? null : 100}
        text={usedPercent === null ? 'Not said' : `${percent.format(usedPercent)}% used`}
      />
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {resetsAt !== null && (
          <span>
            Resets <RelativeTime value={resetsAt} />
          </span>
        )}
        {dated && (
          <span>
            Seen <RelativeTime value={observedAt} />
          </span>
        )}
        {state === 'stale' && <Badge variant="outline">May be out of date</Badge>}
      </p>
    </div>
  );
}

/** Everything that is known about the plan of one account. */
function LimitsView({ limits }: { limits: AccountLimits }) {
  const now = useNow();
  const { windows, counted, lastHit, plan, source, observedAt } = limits;
  return (
    <div className="grid gap-4">
      {plan !== null && (
        <p className="text-sm">
          Plan: <span className="font-medium">{plan}</span>
        </p>
      )}
      {windows.map((window) => (
        <WindowMeter
          key={window.id}
          window={window}
          now={now}
          // What the vendor said has one age, which is below all of them.
          dated={source !== 'live' || window.observedAt !== observedAt}
        />
      ))}
      {lastHit && (
        <p className={cn('text-xs', stillHolds(lastHit, now) ? 'text-destructive' : 'text-muted-foreground')}>
          {limitName(lastHit.minutes)} last reached on {formatDateTime(lastHit.at)}
          {lastHit.resetsAt === null
            ? '. When it resets was not said.'
            : `, ${stillHolds(lastHit, now) ? 'resets' : 'reset'} on ${formatDateTime(lastHit.resetsAt)}.`}
        </p>
      )}
      {windows.length === 0 && (
        <div className="grid gap-1.5 text-xs text-muted-foreground">
          <p>Nothing has reported the limits of this plan yet.</p>
          <dl className="grid gap-1">
            {counted.map(({ minutes, tokens }) => (
              <div key={minutes} className="flex justify-between gap-3">
                <dt>{minutes === 300 ? 'Last 5 hours' : 'Last 7 days'}</dt>
                <dd className="tabular-nums">{formatTokens(tokens)} tokens</dd>
              </div>
            ))}
          </dl>
          <p>Counted by Yoke, not the vendor’s number.</p>
        </div>
      )}
    </div>
  );
}

const SOURCE =
  'As the harness reported it in the last turns. Use outside of Yoke Plane shows after the next turn.';

/** Why there are no live numbers. Nothing where they are turned off: then nobody expects them. */
function whyNotLive(outcome: LiveLimitsOutcome | undefined, harness: string): string | null {
  switch (outcome) {
    case 'turned_off':
      return null;
    case 'unsupported':
      return `Live numbers are unavailable: the login stored for ${harness} cannot read them.`;
    case 'login_refused':
      return 'Live numbers are unavailable: the vendor did not accept the stored login.';
    default:
      return 'Live numbers are unavailable right now.';
  }
}

/** The limits of one account. Asks for live ones when it appears, and shows the last known until they come. */
function LiveLimitsView({ limits, isOwn }: { limits: AccountLimits; isOwn: boolean }) {
  const { slug } = useOrg();
  const { data: outcome, isFetching } = useLiveLimits(slug, limits.account.id, { enabled: isOwn });
  const reason = isOwn ? whyNotLive(outcome, HARNESS_NAMES[limits.account.harness]) : null;
  return (
    <>
      <LimitsView limits={limits} />
      <div role="status" className="grid gap-1.5 text-xs text-muted-foreground">
        {isFetching ? (
          <p className="flex items-center gap-1.5">
            <BusyMark className="size-3.5" />
            <StatusText>Refreshing…</StatusText>
          </p>
        ) : (
          <>
            {outcome !== 'live' && reason !== null && <p>{reason}</p>}
            {limits.observedAt !== null && (outcome === 'live' || limits.source === 'live') ? (
              <p>
                Updated <RelativeTime value={limits.observedAt} />
              </p>
            ) : (
              <p>{SOURCE}</p>
            )}
          </>
        )}
      </div>
    </>
  );
}

/** All subscriptions that the page is about, one card for each. Nothing when there is none. */
export function SubscriptionLimits({ owner }: { owner: 'me' | 'all' }) {
  const { slug, me } = useOrg();
  const { data } = useAccountLimits(slug, owner);
  if (!data || data.items.length === 0) return null;
  return (
    <section aria-label="Limits of subscriptions" className="grid grid-cols-1 gap-3">
      <h2 className="text-base font-semibold">Limits of subscriptions</h2>
      <ul className="grid gap-4 md:grid-cols-2">
        {data.items.map((limits) => (
          <li
            key={limits.account.id}
            className="grid content-start gap-4 rounded-lg border border-border bg-card p-4"
          >
            <div className="grid gap-0.5">
              <h3 className="text-sm font-semibold wrap-anywhere">{limits.account.label}</h3>
              <p className="text-xs text-muted-foreground">
                {HARNESS_NAMES[limits.account.harness]}
                {owner === 'all' && limits.owner && ` · ${limits.owner.displayName}`}
              </p>
            </div>
            {/* The login of somebody else is not used to look at their limits. */}
            <LiveLimitsView limits={limits} isOwn={limits.owner === null || limits.owner.id === me.user.id} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function useLimitsOf(accountId: string | null | undefined, refresh?: number) {
  const { slug, access } = useOrg();
  const wanted = access.useHarnessAccounts && accountId !== null && accountId !== undefined;
  const { data } = useAccountLimits(slug, 'me', { enabled: wanted, refresh });
  return wanted ? data?.items.find(({ account }) => account.id === accountId) : undefined;
}

const TONES: Record<Level, string> = {
  ok: 'text-muted-foreground',
  high: 'text-warning',
  full: 'text-destructive',
};
const WORDS: Record<Level, string> = { ok: '', high: ', nearly used up', full: ', used up' };

export interface LimitIndicatorProps {
  /** The account of the session, or of the one that is about to start. */
  accountId: string | null | undefined;
  /** Changes when a turn reported something new. */
  refresh?: number;
}

/**
 * Opens the limits of the plan behind a session. Its colour and its name say when one is nearly used up, as
 * far as is known. Not there for an API key.
 */
export function LimitIndicator({ accountId, refresh }: LimitIndicatorProps) {
  const limits = useLimitsOf(accountId, refresh);
  const now = useNow();
  if (!limits) return null;
  const level = levelOf(fullestWindow(limits, now)?.usedPercent ?? 0);
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Usage limits${WORDS[level]}`}
        className={cn(
          'inline-flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-accent pointer-coarse:size-10',
          TONES[level],
        )}
      >
        <Gauge aria-hidden className="size-4" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Limits of this session’s account"
        className="grid max-h-(--radix-popover-content-available-height) gap-4 overflow-y-auto"
      >
        <p className="font-medium wrap-anywhere">{limits.account.label}</p>
        <LiveLimitsView limits={limits} isOwn />
      </PopoverContent>
    </Popover>
  );
}

/** The same for the details of a session. Nothing for an API key, or for the account of somebody else. */
export function SessionAccountLimits({ accountId }: { accountId: string | null | undefined }) {
  const limits = useLimitsOf(accountId);
  if (!limits) return null;
  return (
    <section aria-label="Usage limits" className="grid gap-4 border-b border-border pb-4">
      <p className="font-medium wrap-anywhere">{limits.account.label}</p>
      <LiveLimitsView limits={limits} isOwn />
    </section>
  );
}
