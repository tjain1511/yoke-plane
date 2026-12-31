import type { HarnessView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, List, ListRow, PageHeader, Section, useWideSettings } from '@yoke/ui';
import { useHarnesses } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { AUTH_MODE_NAMES, HARNESS_NAMES, lacksAccount } from '../harnesses/harnesses.ts';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { SettingsNavigation } from './settings-navigation.tsx';

/** The first page: on a narrow window the way to all others, everywhere which agents can run. */
export function SettingsPage() {
  useDocumentTitle('Settings');
  const wide = useWideSettings();
  return (
    <>
      <PageHeader title="Settings" description="What the sessions of this organization run on." />
      <div className="grid grid-cols-1 gap-8">
        {!wide && <SettingsNavigation variant="tiles" />}
        <Harnesses />
      </div>
    </>
  );
}

function Harnesses() {
  const { slug } = useOrg();
  const harnesses = useHarnesses(slug);
  return (
    <Section
      title="Harnesses"
      description="The agents that sessions can run here, and whether you can use them."
    >
      <Loaded query={harnesses} failure="The harnesses could not be loaded" headingAs="h3">
        {({ items }) => (
          <List label="Harnesses">
            {items.map((harness) => (
              <HarnessRow key={harness.kind} harness={harness} />
            ))}
          </List>
        )}
      </Loaded>
    </Section>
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
    <ListRow
      headingAs="h3"
      title={HARNESS_NAMES[kind]}
      status={<Badge variant={enabled ? 'success' : 'outline'}>{enabled ? 'Enabled' : 'Not enabled'}</Badge>}
      meta={facts}
      actions={
        enabled &&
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
          <span className="text-xs text-muted-foreground">
            {requiresAccount
              ? `${String(accounts.length)} ${accounts.length === 1 ? 'account' : 'accounts'} you can use`
              : 'Needs no account'}
          </span>
        ))
      }
    />
  );
}
