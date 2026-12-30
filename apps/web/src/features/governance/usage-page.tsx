import { type SettingKey, type SettingsView, UsageGroupBy, type UsageReport } from '@yoke/contracts';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  Alert,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Field,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@yoke/ui';
import { ChartNoAxesColumn } from 'lucide-react';
import { useSettings, useUsage } from '../../api/governance-queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { CostSections } from '../usage/cost-page.tsx';
import { CostBudgets } from './cost-budgets.tsx';
import { Meter } from './meter.tsx';
import { formatCost, formatHours, hasCosts, hoursOf, rowLabel } from './usage.ts';

const ROUTE = '/o/$orgSlug/settings/usage';

const GROUPS: Record<UsageGroupBy, { choice: string; column: string }> = {
  user: { choice: 'Person', column: 'Person' },
  project: { choice: 'Project', column: 'Project' },
  profile: { choice: 'Compute provider', column: 'Compute provider' },
  harness: { choice: 'Harness', column: 'Harness' },
  model: { choice: 'Model', column: 'Model' },
  account: { choice: 'Account', column: 'Account' },
};

/** Machines belong to no model and no account. */
const ofMachines = (by: UsageGroupBy) => by !== 'model' && by !== 'account';

const month = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function UsagePage() {
  useDocumentTitle('Usage');
  const { access } = useOrg();
  const { view = 'machines', by, owner: chosen } = useSearch({ from: ROUTE });
  const navigate = useNavigate({ from: ROUTE });
  const owner = access.readAllUsage ? (chosen ?? 'all') : 'me';
  // One's own usage by person is one line, so it starts with something more useful.
  const first = owner === 'all' ? 'user' : 'project';
  return (
    <>
      <PageHeader
        title="Usage"
        description="What machines and models were used for this month, and what is left of the limits."
      />
      <Tabs
        value={view}
        onValueChange={(next) => {
          void navigate({
            search: ({ owner }) => ({ owner, view: next === 'cost' ? next : undefined }),
            replace: true,
          });
        }}
      >
        <TabsList aria-label="Usage">
          <TabsTrigger value="machines">Machines</TabsTrigger>
          <TabsTrigger value="cost">Cost and tokens</TabsTrigger>
        </TabsList>
        <TabsContent value="machines">
          <Machines owner={owner} groupBy={by !== undefined && ofMachines(by) ? by : first} />
        </TabsContent>
        <TabsContent value="cost">
          <Costs owner={owner} groupBy={by ?? 'model'} />
        </TabsContent>
      </Tabs>
    </>
  );
}

interface ViewProps {
  owner: 'me' | 'all';
  groupBy: UsageGroupBy;
}

function Costs({ owner, groupBy }: ViewProps) {
  return (
    <div className="grid grid-cols-1 gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <p className="text-sm text-muted-foreground">
          {month.format(new Date())}, counted in UTC when a turn ends. In US dollars.
        </p>
        <Filters {...{ owner, groupBy }} options={UsageGroupBy.options} />
      </div>
      <CostBudgets filter={{ owner, groupBy }} />
      <CostSections filter={{ owner, groupBy }} column={GROUPS[groupBy].column} />
    </div>
  );
}

function Machines({ owner, groupBy }: ViewProps) {
  const { slug } = useOrg();
  const usage = useUsage(slug, { groupBy, owner });
  return (
    <div className="grid grid-cols-1 gap-8">
      <Loaded query={usage} failure="The usage could not be loaded">
        {(report) => <Limits report={report} />}
      </Loaded>
      <section aria-label="Breakdown" className="grid grid-cols-1 gap-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="grid gap-1">
            <h2 className="text-base font-semibold">
              {owner === 'all' ? 'Everybody’s machines' : 'Your machines'}
            </h2>
            <p className="text-sm text-muted-foreground">
              {usage.data
                ? `${month.format(new Date(usage.data.from))}, counted in UTC.`
                : 'This month, counted in UTC.'}
            </p>
          </div>
          <Filters {...{ owner, groupBy }} options={UsageGroupBy.options.filter(ofMachines)} />
        </div>
        {/* The limits above say when this did not load, and offer to try again. */}
        {usage.data && <Breakdown report={usage.data} />}
      </section>
    </div>
  );
}

function Filters({ owner, groupBy, options }: ViewProps & { options: readonly UsageGroupBy[] }) {
  const { access } = useOrg();
  const navigate = useNavigate({ from: ROUTE });
  return (
    <div className="flex flex-wrap gap-3">
      {access.readAllUsage && (
        <Field label="Whose" className="w-40">
          <Select
            value={owner}
            onValueChange={(next) => {
              void navigate({
                search: ({ view, by }) => ({ view, by, owner: next === 'me' ? next : undefined }),
                replace: true,
              });
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everybody</SelectItem>
              <SelectItem value="me">Only mine</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      )}
      <Field label="Group by" className="w-44">
        <Select
          value={groupBy}
          onValueChange={(by) => {
            void navigate({
              search: ({ view, owner }) => ({ view, owner, by: UsageGroupBy.parse(by) }),
              replace: true,
            });
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((option) => (
              <SelectItem key={option} value={option}>
                {GROUPS[option].choice}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </div>
  );
}

function Limits({ report: { budget, busySessions } }: { report: UsageReport }) {
  const { slug } = useOrg();
  const settings = useSettings(slug, { scope: 'organization' });
  const { monthlyMachineHours: hours, usedMachineHours: used, exceeded } = budget;
  const perPerson = limitOf(settings.data, 'quota.maxConcurrentSessionsPerUser');
  const inTotal = limitOf(settings.data, 'quota.maxConcurrentSessionsPerOrganization');
  const reached = (count: number, limit: number | null | undefined) =>
    typeof limit === 'number' && count >= limit;
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Limits</CardTitle>
        <CardDescription>
          They come from{' '}
          <Link
            to="/o/$orgSlug/settings/rules"
            params={{ orgSlug: slug }}
            className="rounded-sm underline underline-offset-4 hover:text-foreground"
          >
            Rules and limits
          </Link>
          .
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-6">
        {exceeded && (
          <Alert variant="destructive" title="The machine hours of this month are used up">
            No machine starts or wakes up in this organization, so new sessions, paused ones and those without
            a machine have to wait until next month or a higher limit. Machines that already run go on.
          </Alert>
        )}
        {reached(busySessions.organization, inTotal) && (
          <Alert variant="warning" title="The organization has as many sessions as it may have at once">
            Nobody can start another machine until a session is ended.
          </Alert>
        )}
        {reached(busySessions.caller, perPerson) && (
          <Alert variant="warning" title="You have as many sessions as you may have at once">
            You cannot start another machine until you end one of your sessions. Paused ones count.
          </Alert>
        )}
        <Meter
          label="Machine hours this month"
          value={used}
          limit={hours}
          text={
            hours === null
              ? `${formatHours(used)}, no limit`
              : `${formatHours(used)} of ${formatHours(hours)}`
          }
          hint="Of the whole organization. Paused machines do not use hours."
        />
        <SessionMeter label="Your sessions at once" count={busySessions.caller} limit={perPerson} />
        <SessionMeter label="All sessions at once" count={busySessions.organization} limit={inTotal} />
      </CardContent>
    </Card>
  );
}

/** Undefined until it is known. Null: no limit. */
function limitOf(view: SettingsView | undefined, key: SettingKey): number | null | undefined {
  const value = view?.settings.find((setting) => setting.key === key)?.effective.value;
  return typeof value === 'number' || value === null ? value : undefined;
}

interface SessionMeterProps {
  label: string;
  count: number;
  limit: number | null | undefined;
}

function SessionMeter({ label, count, limit }: SessionMeterProps) {
  const amount = String(count);
  return (
    <Meter
      label={label}
      value={count}
      limit={limit ?? null}
      text={
        limit === undefined
          ? amount
          : limit === null
            ? `${amount}, no limit`
            : `${amount} of ${String(limit)}`
      }
      hint="Sessions that have a machine or a waiting message now, paused ones included."
    />
  );
}

function Breakdown({ report }: { report: UsageReport }) {
  const { rows, groupBy } = report;
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={ChartNoAxesColumn}
        title="No machine was used this month"
        description="As soon as a session gets a machine, its hours appear here."
      />
    );
  }
  const sorted = [...rows].sort((a, b) => b.runningSeconds - a.runningSeconds);
  const most = Math.max(1, ...rows.map(({ runningSeconds }) => runningSeconds));
  const costs = hasCosts(report);
  const numeric = 'text-right whitespace-nowrap tabular-nums';
  return (
    <div className="grid grid-cols-1 gap-3">
      <Table label="Usage this month">
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{GROUPS[groupBy].column}</TableHead>
            <TableHead scope="col">Running</TableHead>
            <TableHead scope="col" className="text-right">
              Paused
            </TableHead>
            <TableHead scope="col" className="text-right">
              Machines
            </TableHead>
            <TableHead scope="col" className="text-right">
              Turns
            </TableHead>
            {costs && (
              <TableHead scope="col" className="text-right">
                Estimated cost
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((row) => (
            <TableRow key={row.key}>
              <TableCell className="min-w-32 font-medium">{rowLabel(report, row)}</TableCell>
              <TableCell label="Running" className="min-w-36">
                <span className="grid gap-1.5">
                  <span className="whitespace-nowrap tabular-nums">
                    {formatHours(hoursOf(row.runningSeconds))}
                  </span>
                  <span aria-hidden className="h-1.5 rounded-full bg-accent">
                    <span
                      className="block h-full rounded-full bg-primary"
                      style={{ width: `${String((row.runningSeconds / most) * 100)}%` }}
                    />
                  </span>
                </span>
              </TableCell>
              <TableCell label="Paused" className={numeric}>
                {formatHours(hoursOf(row.pausedSeconds))}
              </TableCell>
              <TableCell label="Machines" className={numeric}>
                {row.machines}
              </TableCell>
              <TableCell label="Turns" className={numeric}>
                {row.turns}
              </TableCell>
              {costs && (
                <TableCell label="Estimated cost" className={numeric}>
                  {formatCost(row.estimatedCostMicros)}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {costs && (
        <p className="text-xs text-muted-foreground">
          The cost is an estimate from the hourly rates in Rules and limits, not what a provider charges.
        </p>
      )}
    </div>
  );
}
