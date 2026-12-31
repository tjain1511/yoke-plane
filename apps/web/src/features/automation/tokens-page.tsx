import type { ApiTokenView, TokenKind } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import {
  Alert,
  Badge,
  type BadgeProps,
  Button,
  CodeBlock,
  List,
  ListRow,
  PageHeader,
  Panel,
  RelativeTime,
  Section,
  toast,
} from '@yoke/ui';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import {
  useOrganizationTokens,
  usePersonalTokens,
  useRevokeToken,
  useTokenPolicy,
} from '../../api/automation-queries.ts';
import { useProjects } from '../../api/queries.ts';
import { shortId } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { LastUsed } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { curlExample, mcpExample, SCOPES, splitByStatus } from './tokens.ts';

export function TokensPage() {
  useDocumentTitle('API tokens');
  const { slug, access } = useOrg();
  const policy = useTokenPolicy(slug);
  // Not knowing does not stop anyone from trying: the API checks again.
  const enabled = policy.data?.enabled !== false;
  return (
    <>
      <PageHeader
        title="API tokens"
        description="With a token, a program does what a person does here: starts sessions, sends messages, reads answers."
      />
      <div className="grid grid-cols-1 gap-8">
        {!enabled && <TokensOff />}
        <PersonalTokens canCreate={enabled} />
        {access.manageTokens && <OrganizationTokens canCreate={enabled} />}
        <Examples />
      </div>
    </>
  );
}

export function TokensOff() {
  const { access } = useOrg();
  return (
    <Alert variant="warning" title="API tokens are turned off here">
      Existing tokens are refused, and no new one can be made.{' '}
      {access.manageTokens
        ? 'The setting “API tokens” (api.tokensEnabled) decides this.'
        : 'Ask an administrator to turn them on.'}
    </Alert>
  );
}

function CreateLink({ kind, enabled }: { kind: TokenKind; enabled: boolean }) {
  const { slug } = useOrg();
  // Turned off, there is nothing to go to; the page says why.
  if (!enabled) return null;
  return (
    <Button asChild variant={kind === 'personal' ? 'default' : 'outline'} size="sm">
      <Link to="/o/$orgSlug/settings/automation/tokens/new" params={{ orgSlug: slug }} search={{ kind }}>
        <Plus aria-hidden />
        {kind === 'personal' ? 'Create personal token' : 'Create service token'}
      </Link>
    </Button>
  );
}

function PersonalTokens({ canCreate }: { canCreate: boolean }) {
  const { slug, me, organization } = useOrg();
  const tokens = usePersonalTokens(slug);
  return (
    <Section
      title="Yours"
      description="A personal token acts as you, with at most your current role, in one organization."
      action={<CreateLink kind="personal" enabled={canCreate} />}
    >
      <Loaded query={tokens} failure="Your tokens could not be loaded" headingAs="h3">
        {({ items }) => {
          const here = items.filter(({ organizationId }) => organizationId === organization.id);
          const elsewhere = me.organizations.filter(
            ({ id }) =>
              id !== organization.id &&
              items.some(({ organizationId, status }) => organizationId === id && status === 'active'),
          );
          return (
            <>
              <TokenList
                label="Your tokens"
                tokens={here}
                revokeAs="personal"
                empty={`You have no token for ${organization.name}. Make one to use the API from a script or an agent of your own.`}
              />
              {elsewhere.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  You also have tokens in {elsewhere.map(({ name }) => name).join(', ')}. Switch the
                  organization to see them.
                </p>
              )}
            </>
          );
        }}
      </Loaded>
    </Section>
  );
}

function OrganizationTokens({ canCreate }: { canCreate: boolean }) {
  const { slug, me } = useOrg();
  const tokens = useOrganizationTokens(slug);
  return (
    <Section
      title="The organization’s"
      description="A service token belongs to no person and has a role of its own. Tokens of other members are listed too, so that you can revoke them."
      action={<CreateLink kind="service" enabled={canCreate} />}
    >
      <Loaded query={tokens} failure="The tokens of the organization could not be loaded" headingAs="h3">
        {({ items }) => (
          <TokenList
            label="Tokens of the organization"
            tokens={items.filter(({ kind, createdBy }) => kind === 'service' || createdBy?.id !== me.user.id)}
            revokeAs="service"
            empty="There is no service token yet. Make one for a system that should not depend on a person, such as a build server."
          />
        )}
      </Loaded>
    </Section>
  );
}

interface TokenListProps {
  label: string;
  tokens: ApiTokenView[];
  /** Whose right is used to revoke: the person's over their own, or the administrator's. */
  revokeAs: TokenKind;
  empty: string;
}

function TokenList({ label, tokens, revokeAs, empty }: TokenListProps) {
  const [showEnded, setShowEnded] = useState(false);
  const [revoking, setRevoking] = useState<ApiTokenView | null>(null);
  const { working, ended } = splitByStatus(tokens);
  const shown = showEnded ? [...working, ...ended] : working;
  return (
    <div className="grid grid-cols-1 gap-3">
      {shown.length === 0 ? (
        <Panel>
          <p className="text-sm text-muted-foreground">
            {ended.length > 0 ? 'None of the tokens works any more.' : empty}
          </p>
        </Panel>
      ) : (
        <List label={label}>
          {shown.map((token) => (
            <TokenRow key={token.id} token={token} onRevoke={setRevoking} />
          ))}
        </List>
      )}
      {ended.length > 0 && (
        <Button
          variant="link"
          size="sm"
          className="h-auto justify-self-start px-0"
          aria-expanded={showEnded}
          onClick={() => {
            setShowEnded(!showEnded);
          }}
        >
          {showEnded ? 'Hide' : 'Show'} {ended.length} expired or revoked
        </Button>
      )}
      {revoking && (
        <RevokeDialog
          token={revoking}
          revokeAs={revokeAs}
          onClose={() => {
            setRevoking(null);
          }}
        />
      )}
    </div>
  );
}

const STATUS: Record<ApiTokenView['status'], { label: string; variant: BadgeProps['variant'] }> = {
  active: { label: 'Active', variant: 'success' },
  expired: { label: 'Expired', variant: 'warning' },
  revoked: { label: 'Revoked', variant: 'outline' },
};

function TokenRow({ token, onRevoke }: { token: ApiTokenView; onRevoke: (token: ApiTokenView) => void }) {
  const { slug } = useOrg();
  const projects = useProjects(slug);
  const { name, prefix, kind, role, scopes, projectId, status, createdBy, createdAt, revokedAt } = token;
  const project = projects.data?.items.find(({ id }) => id === projectId);
  return (
    <ListRow
      headingAs="h3"
      title={name}
      status={
        <>
          <Badge variant={STATUS[status].variant}>{STATUS[status].label}</Badge>
          <Badge variant="outline">{kind === 'personal' ? 'Personal' : 'Service'}</Badge>
          {role && <Badge variant="outline">Role: {role}</Badge>}
        </>
      }
      meta={[
        <code key="prefix" className="font-mono">
          {prefix}…
        </code>,
        scopes.map((scope) => SCOPES[scope].label).join(', '),
        projectId === null ? 'All projects' : `${project?.name ?? `Project ${shortId(projectId)}`} only`,
        <>
          Created <RelativeTime value={createdAt} /> by{' '}
          {createdBy ? <span title={createdBy.email}>{createdBy.displayName}</span> : 'a former member'}
        </>,
        revokedAt ? (
          <>
            Revoked <RelativeTime value={revokedAt} />
          </>
        ) : (
          <>
            {status === 'expired' ? 'Expired' : 'Expires'} <RelativeTime value={token.expiresAt} />
          </>
        ),
        <>
          Last used: <LastUsed at={token.lastUsedAt} />
        </>,
      ]}
      actions={
        status === 'active' && (
          <Button
            variant="outline"
            size="sm"
            className="text-destructive"
            aria-label={`Revoke ${name}`}
            onClick={() => {
              onRevoke(token);
            }}
          >
            Revoke
          </Button>
        )
      }
    />
  );
}

function RevokeDialog({
  token: { id, name, kind },
  revokeAs,
  onClose,
}: {
  token: ApiTokenView;
  revokeAs: TokenKind;
  onClose: () => void;
}) {
  const { slug } = useOrg();
  const revoke = useRevokeToken(slug, revokeAs);
  return (
    <ConfirmDialog
      title={`Revoke ${name}?`}
      action="Revoke"
      destructive
      isPending={revoke.isPending}
      error={revoke.error}
      onClose={onClose}
      onConfirm={() => {
        revoke.mutate(id, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${name} was revoked` });
            onClose();
          },
        });
      }}
    >
      {kind === 'service'
        ? 'Programs that use it are refused at once, and all its running sessions end: their machines are destroyed, the conversations stay. This cannot be undone.'
        : 'Programs that use it are refused at once. Sessions they started go on and stay with their owner. This cannot be undone.'}
    </ConfirmDialog>
  );
}

function Examples() {
  const { slug } = useOrg();
  const { origin } = window.location;
  return (
    <Section
      title="Use a token"
      description="The same token works for the API and for agents that manage sessions over MCP."
    >
      <Panel>
        <CodeBlock title="List projects with curl" code={curlExample(origin, slug)} />
        <CodeBlock title="Add to Claude Code as an MCP server" code={mcpExample(origin)} />
        <p className="text-sm text-muted-foreground">
          The{' '}
          <a
            href="/api/v1/openapi.json"
            target="_blank"
            rel="noreferrer"
            className="rounded-sm text-foreground underline underline-offset-4"
          >
            OpenAPI document
          </a>{' '}
          describes every request.
        </p>
      </Panel>
    </Section>
  );
}
