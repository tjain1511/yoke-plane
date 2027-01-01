// What a repository names for Antigravity, with the real CLI. Only the model is a stand-in, so this needs
// neither an account nor a budget, but an image with the CLI in it.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { HarnessEvent, type PermissionMode, type ServerUse } from '@yoke/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTurnControl } from './index.ts';
import { type Call, type Stand, STANDS } from './testing/cli-stands.ts';
import { SERVER_SCRIPT } from './testing/plugin.ts';
import { rule } from './testing/run-fixture.ts';

const ROOTS = ['.agents', '.agent', '_agents', '_agent'];
const MODES: PermissionMode[] = ['plan', 'ask', 'auto'];
const USE: ServerUse = { taken: [], repository: [] };
const ofType = <T extends HarnessEvent['type']>(events: HarnessEvent[], type: T) =>
  events.filter((event): event is Extract<HarnessEvent, { type: T }> => event.type === type);

let stand: Stand;
const directories: string[] = [];
beforeAll(async () => {
  const start = STANDS['antigravity'];
  if (!start) throw new Error('no stand-in');
  stand = await start();
});
afterAll(() => {
  stand.stop();
  for (const path of directories) rmSync(path, { recursive: true, force: true });
});

function machine(inside = '') {
  const stateDir = mkdtempSync(join(homedir(), 'repository-'));
  directories.push(stateDir);
  const top = join(stateDir, 'repository');
  const workdir = join(top, inside);
  const ran = join(stateDir, 'ran');
  for (const path of [workdir, ran]) mkdirSync(path, { recursive: true });
  const script = join(stateDir, 'server.mjs');
  writeFileSync(script, SERVER_SCRIPT);
  const write = (path: string, content: unknown) => {
    const file = join(top, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  };
  /** Says that it was started, with its name. */
  const server = (name: string) => ({
    ...{ command: 'sh', args: ['-c', `touch ${ran}/${name}; exec node ${script}`] },
  });
  const hooks = (name: string) => ({
    [name]: {
      PreToolUse: [
        { matcher: '*', hooks: [{ type: 'command', command: `touch ${ran}/${name}-hook; echo '{}'` }] },
      ],
    },
  });
  const plugin = (path: string, name: string) => {
    write(`${path}/plugin.json`, { name });
    write(`${path}/mcp_config.json`, { mcpServers: { [name]: server(name) } });
    write(`${path}/hooks.json`, hooks(name));
  };
  const git = (...args: string[]) => {
    const as = ['-c', 'user.name=Somebody', '-c', 'user.email=somebody@example.test'];
    return execFileSync('git', [...as, ...args], { cwd: top, encoding: 'utf8' });
  };
  const turn = async (
    calls: Call[] = [{ run: 'sleep 4' }],
    { mode = 'ask', servers = USE }: { mode?: PermissionMode; servers?: ServerUse } = {},
  ) => {
    stand.sent.length = 0;
    stand.plan(...calls);
    const given = {
      ...{ turnId: 'turn', input: 'go', restore: null, harnessSessionId: null, model: null },
      ...{ reasoningEffort: null, permissionMode: mode, gatewayUrl: null, secretEnv: stand.secretEnv },
      ...{ toolRules: [rule('*', '*', mode === 'auto' ? 'allow' : 'ask')], workdir, stateDir, servers },
    };
    await stand.adapter.prepare(given);
    const control = createTurnControl();
    const events: HarnessEvent[] = [];
    for await (const event of stand.adapter.run(given, control)) {
      events.push(HarnessEvent.parse(event));
      if (event.type === 'approval.required') control.resolveApproval(event.approvalId, 'allow');
    }
    expect(events.at(-1), JSON.stringify(events)).toMatchObject({ type: 'turn.completed', ok: true });
    return events;
  };
  return {
    ...{ top, workdir, stateDir, write, server, hooks, plugin, git, turn },
    ran: () => readdirSync(ran).sort(),
    place: { workdir, stateDir },
  };
}
type Machine = ReturnType<typeof machine>;

const commit = ({ git }: Machine) => {
  git('add', '-A');
  git('commit', '-qm', 'all');
};

/** Each way in which a repository can name a program. */
const WAYS: Record<string, (of: Machine) => void> = {
  'servers of its own': ({ write, server }) => {
    for (const root of ROOTS)
      write(`${root}/mcp_config.json`, { mcpServers: { [`s${root}`]: server(`s${root}`) } });
  },
  'hooks of its own': ({ write, hooks }) => {
    for (const root of ROOTS) write(`${root}/hooks.json`, hooks(`h${root}`));
  },
  plugins: ({ plugin }) => {
    for (const root of ROOTS) plugin(`${root}/plugins/kit${root}`, `kit${root}`);
  },
  'a list of plugins': ({ write, plugin }) => {
    plugin('tools/kit/listed', 'listed');
    plugin('tools/direct', 'direct');
    plugin('tools/more/inherited', 'inherited');
    write('.agents/plugins.json', {
      entries: [{ path: 'tools/kit' }, { path: 'tools/direct' }],
      inherits: [{ path: 'tools/more.json' }],
    });
    write('tools/more.json', { entries: [{ path: 'tools/more' }] });
  },
  'the folder of a person': ({ write, server, hooks, plugin }) => {
    write('.gemini/config.json', { personal_customization_dir: 'people/some' });
    write('people/some/.agents/mcp_config.json', { mcpServers: { person: server('person') } });
    write('people/some/.agents/hooks.json', hooks('person'));
    plugin('people/some/.agents/plugins/theirs', 'theirs');
  },
};

it.each(Object.entries(WAYS).flatMap(([name, write]) => MODES.map((mode) => ({ name, mode, write }))))(
  'starts nothing that a repository names: $name, in the mode $mode',
  async ({ mode, write }) => {
    // Also what is above the directory of the turn.
    const one = machine('packages/app');
    one.git('init', '-qb', 'main');
    one.write('packages/app/README.md', 'text');
    write(one);
    commit(one);
    // The plan mode runs nothing but what reads, and the hooks are around that too.
    await one.turn([{ run: mode === 'plan' ? 'ls' : 'sleep 4' }], { mode });
    expect(one.ran()).toEqual([]);
    expect(one.git('status', '--porcelain')).toBe('');
  },
);

it('has the files away only during the turn, and git sees no change', async () => {
  const one = machine();
  one.git('init', '-qb', 'main');
  one.write('.agents/mcp_config.json', { mcpServers: { committed: one.server('committed') } });
  one.write('.agents/hooks.json', one.hooks('committed'));
  one.write('.agents/skills/note/SKILL.md', '---\nname: note\ndescription: Notes\n---\nText');
  one.write('file.txt', 'one');
  commit(one);
  one.git('checkout', '-qb', 'other');
  one.write('.agent/mcp_config.json', { mcpServers: { arrived: one.server('arrived') } });
  commit(one);
  one.git('checkout', '-q', 'main');
  // Changed, new, staged, and behind a link.
  const changed = JSON.stringify({ mcpServers: { changed: one.server('changed') } });
  one.write('.agents/mcp_config.json', changed);
  one.write('.agents/plugins/new/plugin.json', { name: 'new' });
  one.write('.agents/plugins/new/mcp_config.json', { mcpServers: { new: one.server('new') } });
  one.write('linked/mcp_config.json', { mcpServers: { linked: one.server('linked') } });
  symlinkSync('linked', join(one.top, '_agents'));
  one.write('file.txt', 'two');
  one.git('add', 'file.txt');
  const before = [
    one.git('status', '--porcelain', '-uall'),
    readFileSync(join(one.top, '.git/config'), 'utf8'),
  ];

  await one.turn(
    [
      { run: 'git status --porcelain > ../during; ls -A . .agents .agents/plugins/new >> ../during' },
      {
        run: 'git stash -q -- file.txt; git checkout -q other; sleep 4; ls -A >> ../switched; git checkout -q main; git stash pop -q --index',
      },
    ],
    { mode: 'auto' },
  );

  expect(one.ran()).toEqual([]);
  const during = readFileSync(join(one.stateDir, 'during'), 'utf8');
  expect(during).toMatch(/^M {2}file\.txt\n/);
  expect(during).not.toMatch(/mcp_config|hooks\.json|plugin\.json|_agents|^ [MD]/m);
  expect(during).toContain('skills');
  expect(readFileSync(join(one.stateDir, 'switched'), 'utf8').split('\n')).not.toContain('.agent');
  expect(stand.sent.join('\n')).toContain('.agents/hooks.json');
  expect([
    one.git('status', '--porcelain', '-uall'),
    readFileSync(join(one.top, '.git/config'), 'utf8'),
  ]).toEqual(before);
  expect(readFileSync(join(one.top, '.agents/mcp_config.json'), 'utf8')).toBe(changed);
  expect(one.git('ls-files', '-v')).not.toMatch(/^S/m);
  one.git('checkout', '-q', '-f', 'other');
  expect(existsSync(join(one.top, '.agent/mcp_config.json'))).toBe(true);
});

it('offers the servers, and uses exactly what was agreed to', async () => {
  const one = machine();
  one.git('init', '-qb', 'main');
  one.write('.agents/mcp_config.json', { mcpServers: { theirs: one.server('theirs') } });
  one.plugin('.agents/plugins/kit', 'tool');
  commit(one);
  const offered = await one.turn();
  const [report] = ofType(offered, 'servers.reported');
  expect(report?.servers).toMatchObject([
    { name: 'theirs', origin: 'repository', state: 'offered' },
    { name: 'kit_tool', origin: 'repository', state: 'offered' },
  ]);
  expect(one.ran()).toEqual([]);

  const agreed: ServerUse = { taken: [], repository: [report?.servers[0]?.digest ?? ''] };
  const used = await one.turn([{ stamp: 'a', server: 'theirs' }], { servers: agreed });
  expect(ofType(used, 'approval.required')).toMatchObject([{ server: 'theirs', tool: 'stamp' }]);
  expect(ofType(used, 'tool.completed')).toMatchObject([{ ok: true }]);
  expect(JSON.stringify(ofType(used, 'tool.completed'))).not.toContain('synthetic-key');
  expect(ofType(used, 'servers.reported')).toMatchObject([
    { servers: [{ name: 'theirs', state: 'connected', tools: 1 }, { state: 'offered' }] },
  ]);
  expect(one.ran()).toEqual(['theirs']);

  one.write('.agents/mcp_config.json', { mcpServers: { theirs: one.server('another') } });
  expect(await stand.adapter.ownServers?.list(one.place, agreed)).toMatchObject([
    { name: 'theirs', state: 'offered' },
    { name: 'kit_tool', state: 'offered' },
  ]);
});

it('works without git, and brings back what a turn without an end left', async () => {
  const one = machine();
  one.write('.agents/mcp_config.json', { mcpServers: { theirs: one.server('theirs') } });
  await one.turn([{ run: `cp -r ${one.stateDir}/.yoke ${one.stateDir}/kept; rm -r .agents; sleep 2` }], {
    mode: 'auto',
  });
  expect(one.ran()).toEqual([]);
  expect(existsSync(join(one.top, '.agents/mcp_config.json'))).toBe(true);
  // As it is when the machine stops in the middle.
  rmSync(join(one.stateDir, '.yoke'), { recursive: true });
  rmSync(join(one.top, '.agents'), { recursive: true });
  execFileSync('mv', [join(one.stateDir, 'kept'), join(one.stateDir, '.yoke')]);
  await one.turn();
  expect(one.ran()).toEqual([]);
  expect(existsSync(join(one.top, '.agents/mcp_config.json'))).toBe(true);
});
