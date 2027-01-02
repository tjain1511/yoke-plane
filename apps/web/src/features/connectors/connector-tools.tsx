import {
  type ConnectorDetail,
  type ConnectorPolicy,
  type ConnectorToolChanges,
  type ConnectorToolView,
  PermissionMode,
  type ToolEffect,
} from '@yoke/contracts';
import {
  Alert,
  Badge,
  type BadgeProps,
  Button,
  Checkbox,
  Field,
  FormSection,
  Label,
  RelativeTime,
  Section,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
  toast,
} from '@yoke/ui';
import { Lock } from 'lucide-react';
import { useId } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { usePutConnectorToolRule, useRefreshConnector, useUpdateConnector } from '../../api/queries.ts';
import { MODE_NAMES } from '../models/modes.ts';
import { useOrg } from '../shell/org-context.ts';
import { Asking, DiscoveryProblem, hasToolChanges } from './connector-status.tsx';
import { DECIDED_BY, EFFECT_NAMES, isStricter, saysReadOnly } from './connectors.ts';

const EFFECTS: readonly ToolEffect[] = ['allow', 'ask', 'deny'];
const EFFECT_VARIANTS: Record<ToolEffect, BadgeProps['variant']> = {
  allow: 'success',
  ask: 'warning',
  deny: 'destructive',
};

const notChanged = (error: unknown) => {
  toast({ variant: 'destructive', title: 'The rule was not changed', description: errorMessage(error) });
};

export function RefreshTools({
  connector,
  prominent = false,
}: {
  connector: ConnectorDetail;
  prominent?: boolean;
}) {
  const { slug } = useOrg();
  const refresh = useRefreshConnector(slug, connector.id);
  const { needsCredential, status, displayName, discovery, auth } = connector;
  return (
    <div className="grid gap-4">
      {refresh.isPending ? (
        <Asking name={displayName} />
      ) : (
        discovery.problem !== null && <DiscoveryProblem problem={discovery.problem} />
      )}
      {refresh.isError && (
        <Alert variant="destructive" title="The tools were not refreshed">
          {errorMessage(refresh.error)}
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant={prominent ? 'default' : 'outline'}
          size={prominent ? 'md' : 'sm'}
          loading={refresh.isPending}
          disabled={needsCredential || status === 'disabled'}
          onClick={() => {
            refresh.mutate();
          }}
        >
          Refresh tools
        </Button>
        <span className="text-xs text-muted-foreground">
          {status === 'disabled' ? (
            'Enable the connector first.'
          ) : needsCredential ? (
            auth === 'oauth' ? (
              'Needs a sign-in first.'
            ) : (
              'Needs a credential first.'
            )
          ) : discovery.refreshedAt ? (
            <>
              Listed <RelativeTime value={discovery.refreshedAt} />
            </>
          ) : (
            'Not listed yet.'
          )}
        </span>
      </div>
    </div>
  );
}

const CHANGES: Record<keyof ConnectorToolChanges, { label: string; variant: BadgeProps['variant'] }> = {
  added: { label: 'Added', variant: 'success' },
  removed: { label: 'Removed', variant: 'destructive' },
  changed: { label: 'Changed', variant: 'info' },
};

/** What the last refresh found, so that a tool cannot change its meaning unnoticed. */
function ToolChanges({ discovery }: Pick<ConnectorDetail, 'discovery'>) {
  const { changes } = discovery;
  if (!changes || !hasToolChanges(discovery)) return null;
  const kinds = (['added', 'removed', 'changed'] as const).filter((kind) => changes[kind].length > 0);
  return (
    <div className="grid gap-3 border-t border-border pt-5">
      <div className="grid gap-1">
        <h3 className="text-sm font-medium">What the last refresh changed</h3>
        <p className="text-xs text-muted-foreground">
          Changed tools have the same name, but another description, schema or annotation. Rules stay as they
          are.
        </p>
      </div>
      <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
        {kinds.map((kind) => (
          <div key={kind} className="contents">
            <dt>
              <Badge variant={CHANGES[kind].variant}>{CHANGES[kind].label}</Badge>
            </dt>
            <dd className="min-w-0 font-mono text-xs leading-6 wrap-anywhere">{changes[kind].join(', ')}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function ToolsCard({ connector }: { connector: ConnectorDetail }) {
  return (
    <Section
      title="Tools"
      description="What agents can call, and whether they have to ask first. It is the same in the modes Auto and Ask; in Plan, tools that are not marked as read-only are refused. A change applies from the next call on."
    >
      <FormSection>
        <RefreshTools connector={connector} />
        <ToolChanges discovery={connector.discovery} />
        {connector.manageable ? (
          <PolicyFields connector={connector} />
        ) : (
          <p className="text-sm text-muted-foreground">
            Without a rule of its own, a tool gets:{' '}
            <EffectBadge effect={connector.policy.defaultEffect} locked={connector.policy.locked} />
          </p>
        )}
      </FormSection>
      <ToolTable connector={connector} />
    </Section>
  );
}

function EffectBadge({ effect, locked }: { effect: ToolEffect; locked: boolean }) {
  return (
    <Badge variant={EFFECT_VARIANTS[effect]}>
      {locked && <Lock aria-hidden />}
      {EFFECT_NAMES[effect]}
      {locked && <span className="sr-only">, locked</span>}
    </Badge>
  );
}

export const DEFAULT_HINTS: Record<ToolEffect, string> = {
  allow: 'Agents call tools without asking.',
  ask: 'The owner of a session is asked before each call, also in the mode Auto. They can allow a tool for the session or for good when it asks.',
  deny: 'Tools without a rule of their own are off.',
};

/** The rules for everybody who uses the connector. */
function PolicyFields({ connector }: { connector: ConnectorDetail }) {
  const { slug } = useOrg();
  const update = useUpdateConnector(slug, connector.id);
  const { scope, plugin } = connector;
  // What was chosen last, so that a second choice while the first is on its way keeps it.
  const policy = (update.isPending ? update.variables.policy : undefined) ?? connector.policy;
  const change = (next: Partial<ConnectorPolicy>) => {
    update.mutateAsync({ policy: { ...policy, ...next } }).catch(notChanged);
  };
  return (
    <div className="grid grid-cols-1 gap-5 border-t border-border pt-5">
      <Field
        label="Default for tools"
        hint={
          (policy.locked
            ? 'Members can only be stricter for themselves. Unlock it to allow everything.'
            : DEFAULT_HINTS[policy.defaultEffect]) +
          (plugin && !policy.allowReadOnly
            ? ` “Deny” would turn off everything, and the plugin ${plugin.name} needs it.`
            : '')
        }
      >
        <Select
          value={policy.defaultEffect}
          onValueChange={(effect) => {
            change({ defaultEffect: effect as ToolEffect });
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {EFFECTS.map((effect) => (
              <SelectItem
                key={effect}
                value={effect}
                disabled={
                  (policy.locked && effect === 'allow') ||
                  (plugin !== null && !policy.allowReadOnly && effect === 'deny')
                }
              >
                {EFFECT_NAMES[effect]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field
        layout="inline"
        label="Allow read-only tools"
        hint="The connector itself says which tools only read. Turn it on only if you trust that."
      >
        <Switch
          checked={policy.allowReadOnly}
          disabled={plugin !== null && policy.allowReadOnly && policy.defaultEffect === 'deny'}
          onCheckedChange={(allowReadOnly) => {
            change({ allowReadOnly });
          }}
        />
      </Field>
      {scope === 'organization' && (
        <Field
          layout="inline"
          label="Lock for members"
          hint={
            policy.defaultEffect === 'allow'
              ? 'Only “Ask” and “Deny” can be locked.'
              : 'Members cannot loosen any rule for themselves.'
          }
        >
          <Switch
            checked={policy.locked}
            disabled={policy.defaultEffect === 'allow'}
            onCheckedChange={(locked) => {
              change({ locked });
            }}
          />
        </Field>
      )}
    </div>
  );
}

/** The permission modes in which something else happens than the badge says. */
const exceptions = ({ effect, modes }: ConnectorToolView) =>
  PermissionMode.options.flatMap((mode) => (modes[mode] === effect ? [] : [[mode, modes[mode]] as const]));

function ToolTable({ connector }: { connector: ConnectorDetail }) {
  const { tools, manageable, scope } = connector;
  // Of a personal connector there is only one person, who needs only one rule.
  const own = scope === 'organization';
  const ruleColumn = own ? 'Rule for everyone' : 'Rule';
  const columns = [
    'Tool',
    'Your agent',
    ...(manageable ? [ruleColumn] : []),
    ...(own ? ['Rule for you'] : []),
  ];
  return (
    <Table label="Tools">
      <TableHeader>
        <TableRow>
          {columns.map((column) => (
            <TableHead key={column} scope="col">
              {column}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {tools.length === 0 && (
          <TableEmpty colSpan={columns.length}>
            {connector.discovery.refreshedAt === null
              ? 'Refresh the tools to see them here.'
              : 'The connector offers no tools.'}
          </TableEmpty>
        )}
        {tools.map((tool) => (
          <TableRow key={tool.name}>
            <TableCell className="min-w-56">
              <div className="grid gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-medium wrap-anywhere">{tool.name}</span>
                  {saysReadOnly(tool) && <Badge variant="outline">Read-only</Badge>}
                </span>
                {(tool.description ?? tool.title) && (
                  <span className="line-clamp-3 max-w-prose text-xs text-muted-foreground">
                    {tool.description ?? tool.title}
                  </span>
                )}
              </div>
            </TableCell>
            <TableCell label="Your agent" className="min-w-36">
              <div className="grid justify-items-start gap-1 @max-xl/table:justify-items-end">
                <EffectBadge effect={tool.effect} locked={tool.locked} />
                <span className="text-xs text-muted-foreground">{DECIDED_BY[tool.decidedBy]}</span>
                {exceptions(tool).map(([mode, effect]) => (
                  <span key={mode} className="text-xs text-muted-foreground">
                    In {MODE_NAMES[mode]}: {EFFECT_NAMES[effect]}
                  </span>
                ))}
              </div>
            </TableCell>
            {manageable && (
              <TableCell label={ruleColumn}>
                <ConnectorRule connector={connector} tool={tool} lockable={own} />
              </TableCell>
            )}
            {own && (
              <TableCell label="Rule for you">
                <OwnRule connector={connector} tool={tool} />
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** A choice of its own, because a select cannot have an empty value. */
const NO_RULE = 'none';

function RuleSelect({
  label,
  value,
  refused,
  onChange,
}: {
  label: string;
  value: ToolEffect | null;
  refused: (effect: ToolEffect) => boolean;
  onChange: (effect: ToolEffect | null) => void;
}) {
  return (
    <Select
      value={value ?? NO_RULE}
      onValueChange={(next) => {
        onChange(next === NO_RULE ? null : (next as ToolEffect));
      }}
    >
      <SelectTrigger aria-label={label} className="w-28">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NO_RULE}>No rule</SelectItem>
        {EFFECTS.map((effect) => (
          <SelectItem key={effect} value={effect} disabled={refused(effect)}>
            {EFFECT_NAMES[effect]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

interface RuleProps {
  connector: ConnectorDetail;
  tool: ConnectorToolView;
}

function ConnectorRule({ connector, tool, lockable }: RuleProps & { lockable: boolean }) {
  const { slug } = useOrg();
  const put = usePutConnectorToolRule(slug, connector.id);
  const lockId = useId();
  const { name, rules } = tool;
  // Of a personal connector the person's own rule is the same thing. It can be one from an older version.
  const own = !lockable && rules.user !== null ? { effect: rules.user, locked: false } : null;
  const { effect, locked } =
    (put.isPending && put.variables) || (own ?? rules.connector ?? { effect: null, locked: false });
  const save = (rule: { effect: ToolEffect | null; locked: boolean }) => {
    put.mutateAsync({ level: 'connector', tool: name, ...rule }).catch(notChanged);
  };
  return (
    <div className="flex items-center gap-3 @max-xl/table:gap-2">
      <RuleSelect
        label={`Rule for ${name}`}
        value={effect}
        refused={() => false}
        onChange={(next) => {
          // There is nothing to lock in “Allow” or in no rule at all.
          save({ effect: next, locked: locked && next !== null && next !== 'allow' });
        }}
      />
      {lockable && (
        <span className="flex items-center gap-1.5">
          <Checkbox
            id={lockId}
            aria-label={`Lock the rule for ${name}`}
            checked={locked}
            disabled={effect === null || effect === 'allow'}
            onCheckedChange={(next) => {
              save({ effect, locked: next === true });
            }}
          />
          <Label htmlFor={lockId} className="text-xs whitespace-nowrap text-muted-foreground">
            Lock
          </Label>
        </span>
      )}
    </div>
  );
}

function OwnRule({ connector, tool }: RuleProps) {
  const { slug } = useOrg();
  const put = usePutConnectorToolRule(slug, connector.id);
  const { policy } = connector;
  /** What applies without the person's own rule. */
  const base =
    tool.rules.connector?.effect ??
    (saysReadOnly(tool) && policy.allowReadOnly ? 'allow' : policy.defaultEffect);
  return (
    <RuleSelect
      label={`Your own rule for ${tool.name}`}
      value={put.isPending ? put.variables.effect : tool.rules.user}
      // Under a lock a looser rule would be stored and do nothing.
      refused={(effect) => tool.locked && !isStricter(effect, base)}
      onChange={(effect) => {
        put.mutateAsync({ level: 'user', tool: tool.name, effect, locked: false }).catch(notChanged);
      }}
    />
  );
}
