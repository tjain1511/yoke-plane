import type {
  PluginContents,
  PluginHook,
  PluginRemoteServer,
  PluginServer,
  PluginSupportByHarness,
} from '@yoke/contracts';
import { Alert, Checkbox, CollapsibleCard, Label } from '@yoke/ui';
import { type ReactNode, useId } from 'react';
import { SERVERS_COST } from './plugin-servers.tsx';
import { supportOf } from './plugins.ts';

interface PluginContentsViewProps {
  contents: PluginContents;
  harnesses: PluginSupportByHarness | undefined;
  /** How a file of it is shown, where it can be read. */
  script?: (path: string) => ReactNode;
  /** How a server with an address is doing, or what it will need. */
  remote: (server: PluginRemoteServer) => ReactNode;
}

/** Everything that a plugin brings, with what it runs first: that is what somebody has to decide about. */
export function PluginContentsView({ contents, harnesses, script, remote }: PluginContentsViewProps) {
  const { hooks, servers, remoteServers, scripts, skills, commands, agents, notes } = contents;
  return (
    <div className="grid min-w-0 gap-5 text-sm">
      {hooks.length > 0 && (
        <Group title="Hooks" hint="They run on the machine at these moments, and nobody is asked.">
          {hooks.map((hook, index) => (
            <li key={index}>
              <HookRow hook={hook} />
            </li>
          ))}
        </Group>
      )}
      {servers.length > 0 && (
        <Group
          title="MCP servers"
          hint="They run on the machine, like the commands of the agent, and the permission mode decides about their tools: in Auto nobody is asked. They are no connectors, so there are no rules for single tools."
        >
          {servers.map((server) => (
            <li key={server.name}>
              <ServerRow server={server} />
            </li>
          ))}
        </Group>
      )}
      {servers.length + remoteServers.length > 0 && (
        <p className="text-xs">
          It brings{' '}
          {servers.length + remoteServers.length === 1
            ? 'an MCP server'
            : `${String(servers.length + remoteServers.length)} MCP servers`}
          . {SERVERS_COST}
        </p>
      )}
      {scripts.length > 0 && (
        <Folded title="Files that can be run" count={scripts.length}>
          {scripts.map(({ path }) => (
            <li key={path} className="min-w-0">
              {script ? script(path) : <code className="font-mono text-xs wrap-anywhere">{path}</code>}
            </li>
          ))}
        </Folded>
      )}
      <Parts title="Skills" parts={skills} />
      <Parts
        title="Commands"
        parts={commands.map(({ name, description, argumentHint }) => ({
          name: `/${name}${argumentHint === '' ? '' : ` ${argumentHint}`}`,
          description,
        }))}
      />
      <Parts title="Subagents" parts={agents} />
      {remoteServers.length > 0 && (
        <Group
          title="MCP servers with an address"
          hint="Sessions with the plugin reach each of them through a connector, with its rules and its sign-in. It comes and goes with the plugin, and nobody can take it away by itself. A connector that you have for the same address is used instead of a new one."
        >
          {remoteServers.map((server) => (
            <li key={server.name} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
              <span className="grid min-w-0 flex-1 basis-48 gap-0.5 wrap-anywhere">
                <span className="font-mono text-xs font-medium">{server.name}</span>
                <span className="text-xs text-muted-foreground">{server.url}</span>
              </span>
              {remote(server)}
            </li>
          ))}
        </Group>
      )}
      {harnesses && (
        <Group title="In each harness">
          {supportOf(contents, harnesses).map(({ harness, missing }) => (
            <li key={harness}>
              <span className="font-medium">{harness}</span>:{' '}
              {missing.length === 0 ? 'everything above' : `without ${missing.join(', ')}`}
            </li>
          ))}
        </Group>
      )}
      {notes.length > 0 && (
        <Folded title="Left out, or good to know" count={notes.length}>
          {notes.map((note) => (
            <li key={note} className="wrap-anywhere">
              {note}
            </li>
          ))}
        </Folded>
      )}
    </div>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-2">
      <h3 id={id} className="font-medium">
        {title}
      </h3>
      {hint !== undefined && <p className="text-xs text-muted-foreground">{hint}</p>}
      <ul aria-labelledby={id} className="grid min-w-0 gap-2">
        {children}
      </ul>
    </section>
  );
}

/** A list that may be long, closed at first. */
const Folded = ({ title, count, children }: { title: string; count: number; children: ReactNode }) => (
  <CollapsibleCard
    summary={
      <>
        <span className="font-medium">{title}</span>
        <span className="ml-auto text-xs text-muted-foreground">{count}</span>
      </>
    }
  >
    <ul aria-label={title} className="grid min-w-0 gap-2">
      {children}
    </ul>
  </CollapsibleCard>
);

const Parts = ({ title, parts }: { title: string; parts: { name: string; description: string }[] }) =>
  parts.length > 0 && (
    <Folded title={title} count={parts.length}>
      {parts.map(({ name, description }) => (
        <li key={name} className="grid gap-0.5">
          <span className="font-mono text-xs font-medium wrap-anywhere">{name}</span>
          <span className="line-clamp-3 text-xs text-muted-foreground wrap-anywhere">{description}</span>
        </li>
      ))}
    </Folded>
  );

const Command = ({ words }: { words: string[] }) => (
  <code className="block rounded-md bg-muted px-2 py-1.5 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
    {words.join(' ')}
  </code>
);

const HookRow = ({ hook: { event, matcher, command, args, async } }: { hook: PluginHook }) => (
  <div className="grid min-w-0 gap-1">
    <p className="wrap-anywhere">
      <span className="font-mono text-xs font-medium">{event}</span>
      {matcher !== '' && (
        <>
          {' '}
          for <span className="font-mono text-xs">{matcher}</span>
        </>
      )}
      {async && <span className="text-muted-foreground">, without waiting for it</span>}
    </p>
    <Command words={[command, ...(args ?? [])]} />
  </div>
);

const ServerRow = ({ server: { name, command, args, needs } }: { server: PluginServer }) => (
  <div className="grid min-w-0 gap-1">
    <p className="font-mono text-xs font-medium wrap-anywhere">{name}</p>
    <Command words={[command, ...args]} />
    {needs.length > 0 && (
      <p className="text-xs text-muted-foreground wrap-anywhere">
        It needs these variables, which the session gets from its secrets:{' '}
        <span className="font-mono">{needs.join(', ')}</span>
      </p>
    )}
  </div>
);

/** The word without which nothing that runs commands is stored. */
export function Acknowledge({
  checked,
  shared,
  onChange,
}: {
  checked: boolean;
  shared: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <Alert variant="warning" title="This plugin runs commands on the machines of sessions">
      <div className="grid gap-3">
        <p>
          Its hooks, its MCP servers and the files they use run without a question, with everything that the
          agent of the session can reach{shared ? ', also in the sessions of others' : ''}. Add it only if you
          trust whoever wrote it.
        </p>
        <div className="flex items-start gap-2">
          <Checkbox
            id={id}
            checked={checked}
            onCheckedChange={(next) => {
              onChange(next === true);
            }}
          />
          <Label htmlFor={id} className="pt-px">
            I have seen what it runs, and it may run without asking
          </Label>
        </div>
      </div>
    </Alert>
  );
}
