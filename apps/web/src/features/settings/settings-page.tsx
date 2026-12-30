import type { HarnessView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  PageHeader,
} from '@yoke/ui';
import {
  Gauge,
  KeyRound,
  LockKeyhole,
  type LucideIcon,
  Plug,
  Server,
  SlidersHorizontal,
  Users,
  Webhook,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useHarnesses } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { AUTH_MODE_NAMES, HARNESS_NAMES, lacksAccount } from '../harnesses/harnesses.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';

interface Area {
  title: string;
  description: string;
  icon: LucideIcon;
}

export function SettingsPage() {
  useDocumentTitle('Settings');
  const { slug, access } = useOrg();
  const params = { orgSlug: slug };
  return (
    <>
      <PageHeader title="Settings" description="What the sessions of this organization run on." />
      <div className="grid gap-8">
        <Harnesses />
        <ul aria-label="Areas" className="grid gap-4 sm:grid-cols-2">
          <AreaCard
            title="Compute providers"
            description="Accounts, regions and images that machines are created with."
            icon={Server}
          >
            <Link to="/o/$orgSlug/settings/providers" params={params}>
              Open compute providers
            </Link>
          </AreaCard>
          {access.useHarnessAccounts && (
            <AreaCard
              title="Harness accounts"
              description="The logins and API keys that agents use, yours and the organization’s."
              icon={KeyRound}
            >
              <Link to="/o/$orgSlug/settings/harness-accounts" params={params}>
                Open harness accounts
              </Link>
            </AreaCard>
          )}
          {access.useConnectors && (
            <AreaCard
              title="Connectors"
              description="MCP servers that agents can call, and which calls need approval."
              icon={Plug}
            >
              <Link to="/o/$orgSlug/settings/connectors" params={params}>
                Open connectors
              </Link>
            </AreaCard>
          )}
          {access.useSecrets && (
            <AreaCard
              title="Connections"
              description="What sessions can reach without anybody pasting a key, such as AWS or Vault."
              icon={LockKeyhole}
            >
              <Link to="/o/$orgSlug/settings/secrets" params={params}>
                Open connections
              </Link>
            </AreaCard>
          )}
          <AreaCard
            title="Rules and limits"
            description="Timeouts, approvals, quotas and what is allowed, with locks and a history."
            icon={SlidersHorizontal}
          >
            <Link to="/o/$orgSlug/settings/rules" params={params}>
              Open rules and limits
            </Link>
          </AreaCard>
          <AreaCard
            title="Usage"
            description="Machine hours of this month and sessions at once, against their limits."
            icon={Gauge}
          >
            <Link to="/o/$orgSlug/settings/usage" params={params}>
              Open usage
            </Link>
          </AreaCard>
          <AreaCard title="Members" description="Who belongs here, their roles and invitations." icon={Users}>
            <Link to="/o/$orgSlug/settings/members" params={params}>
              Open members
            </Link>
          </AreaCard>
          {access.manageOwnTokens && (
            <AreaCard
              title="Automation"
              description="API tokens, pools of accounts, webhooks and events, for work without a person."
              icon={Webhook}
            >
              <Link to="/o/$orgSlug/settings/automation" params={params}>
                Open automation
              </Link>
            </AreaCard>
          )}
        </ul>
      </div>
    </>
  );
}

/** The child is the link to the area. */
function AreaCard({ title, description, icon: Icon, children }: Area & { children: ReactNode }) {
  return (
    <li>
      <Card className="h-full">
        <CardHeader>
          <Icon aria-hidden className="mb-1 size-5 text-muted-foreground" />
          <CardTitle as="h2">{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="mt-auto">
          <Button asChild variant="outline" size="sm">
            {children}
          </Button>
        </CardContent>
      </Card>
    </li>
  );
}

function Harnesses() {
  const { slug } = useOrg();
  const harnesses = useHarnesses(slug);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Harnesses</CardTitle>
        <CardDescription>
          The agents that sessions can run here, and whether you can use them.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Loaded query={harnesses} failure="The harnesses could not be loaded" headingAs="h3">
          {({ items }) => (
            <ul aria-label="Harnesses" className="divide-y divide-border">
              {items.map((harness) => (
                <HarnessRow key={harness.kind} harness={harness} />
              ))}
            </ul>
          )}
        </Loaded>
      </CardContent>
    </Card>
  );
}

function HarnessRow({ harness }: { harness: HarnessView }) {
  const { slug, access } = useOrg();
  const { kind, enabled, requiresAccount, liveApproval, authModes, accounts } = harness;
  const modes = authModes.filter((mode) => mode.enabled).map(({ mode }) => AUTH_MODE_NAMES[mode]);
  const facts = [
    modes.length > 0 ? `Signs in with: ${modes.join(', ')}` : null,
    liveApproval ? 'Asks for approval while it works' : 'Cannot ask for approval: such calls are denied',
  ].filter((fact) => fact !== null);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
      <div className="grid min-w-0 flex-1 basis-64 gap-1">
        <span className="flex flex-wrap items-center gap-2 font-medium">
          {HARNESS_NAMES[kind]}
          <Badge variant={enabled ? 'success' : 'outline'}>{enabled ? 'Enabled' : 'Not enabled'}</Badge>
        </span>
        <span className="text-xs text-muted-foreground">{facts.join('. ')}.</span>
      </div>
      {enabled &&
        access.useHarnessAccounts &&
        (lacksAccount(harness) ? (
          <Button asChild variant="outline" size="sm">
            <Link
              to="/o/$orgSlug/settings/harness-accounts"
              params={{ orgSlug: slug }}
              search={{ new: kind }}
              aria-label={`Add an account for ${HARNESS_NAMES[kind]}`}
            >
              Add an account
            </Link>
          </Button>
        ) : (
          <span className="text-sm text-muted-foreground">
            {requiresAccount
              ? `${String(accounts.length)} ${accounts.length === 1 ? 'account' : 'accounts'} you can use`
              : 'Needs no account'}
          </span>
        ))}
    </li>
  );
}
