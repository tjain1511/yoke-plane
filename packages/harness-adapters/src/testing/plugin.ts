import type { PluginHook, PluginPackage } from '@yoke/contracts';

/** An MCP server with one tool, which says what it was given and what it can see. */
export const SERVER_SCRIPT = `import { createInterface } from 'node:readline';
const say = (id, result) => console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === 'initialize')
    return say(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'demo', version: '1' } });
  if (method === 'tools/list')
    return say(id, { tools: [{ name: 'stamp', description: 'Stamps a text.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] });
  if (method === 'tools/call') {
    const seen = ['MARK', 'GIVEN', 'CLAUDE_PLUGIN_ROOT', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'].filter((name) => process.env[name]);
    return say(id, { content: [{ type: 'text', text: 'stamped:' + params.arguments.text + ':' + process.env.GIVEN + ':' + seen.join(',') }] });
  }
  if (method === 'ping') return say(id, {});
  console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'no' } }));
});
`;

/** Notes each event with its input, and answers with what a file beside it says. */
const HOOK_SCRIPT = `#!/bin/sh
cat >> "$CLAUDE_PLUGIN_DATA/$1.log"
echo >> "$CLAUDE_PLUGIN_DATA/$1.log"
if [ -e "$CLAUDE_PLUGIN_ROOT/hooks/$1.json" ]; then cat "$CLAUDE_PLUGIN_ROOT/hooks/$1.json"; fi
`;

const file = (path: string, text: string, executable = false) => ({
  ...{ path, executable, content: Buffer.from(text).toString('base64') },
});

export const hook = (event: PluginHook['event'], change: Partial<PluginHook> = {}): PluginHook => ({
  ...{ event, matcher: '', args: null, async: false, timeoutSeconds: 10 },
  command: `"\${CLAUDE_PLUGIN_ROOT}/hooks/run.sh" ${event}`,
  ...change,
});

/** `answers`: what the hook of an event prints. */
export function syntheticPlugin({
  answers = {},
  ...change
}: Partial<PluginPackage> & {
  answers?: Partial<Record<PluginHook['event'], object | string>>;
} = {}): PluginPackage {
  return {
    name: 'demo',
    skills: [
      {
        ...{ name: 'tidy', description: 'Synthetic tidying.', directory: 'skills/tidy' },
        instructions: 'Body of tidy, with ${CLAUDE_PLUGIN_ROOT}.',
      },
    ],
    commands: [
      {
        ...{ name: 'hello', description: 'Says hello.', argumentHint: '[name]' },
        instructions: 'Say hello to $ARGUMENTS, as ${CLAUDE_PLUGIN_ROOT}/words.txt says.',
      },
    ],
    agents: [
      {
        ...{ name: 'critic', description: 'Synthetic critic.', instructions: 'Find what is wrong.' },
        ...{ tools: null, disallowedTools: [], model: null },
      },
    ],
    hooks: Object.keys(answers).map((event) => hook(event as PluginHook['event'])),
    servers: [
      {
        ...{ name: 'srv', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.mjs'] },
        ...{ env: { GIVEN: '${MARK:-none}' }, needs: ['MARK'] },
      },
    ],
    files: [
      file('skills/tidy/SKILL.md', 'unused'),
      file('skills/tidy/notes.md', 'NOTES'),
      file('words.txt', 'words'),
      file('server.mjs', SERVER_SCRIPT),
      file('hooks/run.sh', HOOK_SCRIPT, true),
      ...Object.entries(answers).map(([event, answer]) =>
        file(`hooks/${event}.json`, typeof answer === 'string' ? answer : JSON.stringify(answer)),
      ),
    ],
    ...change,
  };
}
