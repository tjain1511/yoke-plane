import { createHash, randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  AccessOpened,
  AccessServerFrame,
  ConnectorDetail,
  HarnessAccountView,
  type MachineView,
  ProviderProfileDetail,
  ProviderProfileList,
  type SessionEvent,
} from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { Conversation, ORG } from '../support/conversation.ts';
import { PROMPT, until } from '../support/settings.ts';
import { harness, inTerminal, kind, login, providers, report, required, timed } from './installation.ts';

// One session at one real provider, driven as its user would: e2e/hosted-live.sh says how to run it.
// What it prints has no credentials in it.

/** How long to leave the machine paused, once for each number: a control plane forgets a connection too. */
const PAUSES = (process.env['HOSTED_IDLE'] ?? '')
  .split(',')
  .filter((text) => text !== '')
  .map(Number);
const CONNECTOR_URL = process.env['HOSTED_CONNECTOR_URL'];
const UPGRADE = process.env['HOSTED_UPGRADE'] === '1';
/** Short enough to see a pause, long enough for a person to read an answer or to upgrade the installation. */
const IDLE = UPGRADE ? 900 : 120;
/** Also what is left running at most, if everything else fails. */
const LIFETIME = 2_400;
/** For one turn, with a new machine and its installation before it. */
const TURN = 600;

const describeEvent = (event: SessionEvent): string | undefined => {
  switch (event.type) {
    case 'machine.status':
      return `machine ${String(event.machine.generation)} is ${event.machine.status}${event.machine.failure ? `: ${event.machine.failure}` : ''}`;
    case 'turn.failed':
      return `turn failed: ${event.error}`;
    default:
      return undefined;
  }
};

let person: Browser;
let account: HarnessAccountView | undefined;
let connector: ConnectorDetail | undefined;
let session: Conversation | undefined;
const conversation = (): Conversation => {
  if (!session) throw new Error('the session was not started');
  return session;
};
const machine = async (): Promise<MachineView | null> => (await conversation().session()).machine;
const machineToBe = (status: MachineView['status'], limitSeconds: number) =>
  until(`the machine to be ${status}`, limitSeconds, async () => {
    // A person looks less often than the tests of a local stack.
    await sleep(1_000);
    return (await machine())?.status === status;
  });

/** Sends a message, allows what the agent asks for, and reports when words arrived. */
async function ask(what: string, turnId: string): Promise<string> {
  const talk = conversation();
  const since = performance.now();
  const decided = new Set<string>();
  let firstWords: number | undefined;
  const end = until(`the end of the turn (${what})`, TURN, async () => {
    const events = talk.stream.ofTurn(turnId);
    if (firstWords === undefined && events.some(({ type }) => type === 'message.delta')) {
      firstWords = performance.now() - since;
    }
    for (const event of events) {
      if (event.type !== 'approval.required' || decided.has(event.approval.id)) continue;
      decided.add(event.approval.id);
      report(`allowing ${event.approval.connector}/${event.approval.tool}`);
      expect(await talk.decide(event.approval, 'allow')).toBe('ok');
    }
    return events.some(({ type }) => /^turn\.(completed|failed|interrupted)$/.test(type));
  });
  await end;
  const answer = await talk.answer(turnId, PROMPT);
  const deltas = talk.stream.ofTurn(turnId).filter(({ type }) => type === 'message.delta').length;
  report(
    `${what}: first words after ${((firstWords ?? 0) / 1000).toFixed(1)} s, end after ` +
      `${((performance.now() - since) / 1000).toFixed(1)} s, ${String(deltas)} pieces, ` +
      `${String(decided.size)} approvals: ${JSON.stringify(answer.slice(0, 200))}`,
  );
  return answer;
}
const say = async (what: string, body: string): Promise<string> => ask(what, await conversation().send(body));

/** Sends bytes to a port of the machine, as a tool of the user would, and returns what came back. */
async function throughPort(port: number, request: string): Promise<{ answer: Buffer; ended: string }> {
  const opened = await person.post(`${conversation().path}/access`, AccessOpened, { kind: 'port', port });
  const socket = person.openSocket(`${opened.streamPath}?ticket=${opened.ticket}`);
  const pieces: Buffer[] = [];
  let ended: string | undefined;
  socket.on('message', (data: Buffer, isBinary) => {
    if (isBinary) {
      pieces.push(data);
      return;
    }
    const frame = AccessServerFrame.parse(JSON.parse(data.toString()));
    if (frame.type === 'ready') socket.send(Buffer.from(request), { binary: true });
    else if (frame.type === 'ended') ended = frame.reason;
  });
  socket.on('error', (error) => (ended ??= error.message));
  socket.on('close', () => (ended ??= 'closed without a reason'));
  try {
    return {
      ended: await until('the end of the connection', 60, () => ended),
      answer: Buffer.concat(pieces),
    };
  } finally {
    socket.close();
  }
}
const get = (path: string): string => `GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`;

beforeAll(async () => {
  person = await Browser.signInAs(required('HOSTED_USER'), required('HOSTED_PASSWORD'));
});

// Whatever happened, the machine must go.
afterAll(async () => {
  if (session) {
    session.stream.close();
    if ((await session.session()).status === 'open') await session.end();
    await machineToBe('destroyed', 280).catch((error: unknown) => {
      report(`THE MACHINE MAY STILL EXIST: ${String(error)}`);
    });
    const talk = session;
    const noted = talk.stream.events.map(describeEvent).filter((line) => line !== undefined);
    console.log([`events of ${talk.id}`, ...noted].join('\n  '));
  }
  // Sessions keep their history without them.
  if (connector) await person.refusal(`${ORG}/connectors/${connector.id}`, { method: 'DELETE' });
  if (account) await person.refusal(`${ORG}/harness-accounts/${account.id}`, { method: 'DELETE' });
});

describe(`${harness} on ${kind}`, () => {
  const [a, b] = [randomInt(10_000, 99_999), randomInt(1_000, 9_999)];
  const product = String(a * b);
  let profileId: string;

  it('connects the provider', async () => {
    const values = providers[kind]?.();
    if (!values) throw new Error(`unknown provider ${kind}`);
    const name = `live ${kind} ${harness}`;
    const path = `${ORG}/provider-profiles`;
    const known = (await person.get(path, ProviderProfileList)).items.find((item) => item.name === name);
    const { id } = known
      ? await person.post(`${path}/${known.id}/versions`, ProviderProfileDetail, values)
      : await person.post(path, ProviderProfileDetail, { kind, name, ...values });
    profileId = id;
    const [checked] = (await person.post(`${path}/${id}/validate`, ProviderProfileDetail, {})).versions;
    report(`profile ${id}, version ${String(checked?.version)}: ${JSON.stringify(checked?.validation)}`);
    expect(checked?.validation).toMatchObject({ state: 'valid', problems: [] });
    await person.post(`${path}/${id}/enable`, ProviderProfileDetail, {});
  });

  it.runIf(CONNECTOR_URL)('adds the connector and reads its tools', async () => {
    connector = await person.post(`${ORG}/connectors`, ConnectorDetail, {
      name: `live-${String(randomInt(1_000_000))}`,
      displayName: 'Live check',
      scope: 'personal',
      transport: 'http',
      url: CONNECTOR_URL,
      auth: 'none',
      policy: { defaultEffect: 'ask', allowReadOnly: false, locked: false },
    });
    const { status, body } = await person.call(`${ORG}/connectors/${connector.id}/refresh`, {
      method: 'POST',
    });
    expect(status, JSON.stringify(body)).toBe(200);
    connector = ConnectorDetail.parse(body);
    report(`connector ${connector.name}: ${connector.tools.map(({ name }) => name).join(', ')}`);
    expect(connector.discovery.problem).toBeNull();
  });

  it('answers from a machine at the provider, with words of the real model', async () => {
    account = await person.post(`${ORG}/harness-accounts`, HarnessAccountView, {
      harness,
      mode: 'subscription_stored',
      scope: 'personal',
      label: `live ${String(randomInt(1_000_000))}`,
      credential: login(),
    });
    const question =
      `Work out ${String(a)} * ${String(b)}. Write only the digits of the result into the file ` +
      `result.txt in the current directory with your shell, then explain in three sentences how to ` +
      `check such a product by hand, and end with the result as plain digits.`;
    session = await Conversation.start(person, question, {
      harness,
      harnessAccountId: account.id,
      providerProfileId: profileId,
      title: `Live: ${harness} on ${kind}`,
      idleTimeoutSeconds: IDLE,
      maxLifetimeSeconds: LIFETIME,
      keepOpen: true,
      ...(connector && { connectorIds: [connector.id] }),
    });
    report(`session ${session.id}`);
    const answer = await ask('first turn', await session.firstTurn());
    expect(answer.replace(/[\s,._*]/g, '')).toContain(product);
    expect((await session.session()).provider).toMatchObject({ kind });
  });

  it('reads the file back in the next turn', async () => {
    const answer = await say('second turn', 'Run `cat result.txt` and reply with its content only.');
    expect(answer).toContain(product);
  });

  it('opens a terminal on the same machine', async () => {
    const shown = await timed('terminal', () =>
      inTerminal(
        conversation(),
        // The last part starts a process whose parent ends first, as Codex does. An init collects it.
        'for tool in script stty; do command -v $tool || echo no-$tool; done; tty; stty size; id -un; . /etc/os-release; echo "$PRETTY_NAME $(uname -m)"; ps -p 1 -o comm=; cat result.txt; (sh -c "exit 0" &); sleep 2; ps -eo stat=,comm= | sed -n "s/^Z/finished-but-kept /p"',
      ),
    );
    report(`the terminal showed ${JSON.stringify(shown)}`);
    expect(shown).toContain(product);
  });

  it.runIf(CONNECTOR_URL)('calls the connector from the machine, through the public gateway', async () => {
    const name = connector?.name ?? '';
    const talk = conversation();
    const turnId = await talk.send(
      `Use a search tool of the MCP server "yoke" whose name begins with "${name}__" exactly once, to look up ` +
        `"Azure Blob Storage access tiers". No other tools. Then reply with one sentence from the result.`,
    );
    await ask('connector turn', turnId);
    const events = talk.stream.ofTurn(turnId);
    for (const event of events) {
      if (event.type === 'tool.requested') report(`the agent called ${event.connector}/${event.tool}`);
      if (event.type === 'approval.required') report(`the question came from the ${event.approval.source}`);
      if (event.type === 'tool.completed') {
        report(
          `answer, ok ${String(event.ok)}: ${JSON.stringify((event.text ?? event.error ?? '').slice(0, 300))}`,
        );
      }
    }
    const called = events.find(
      (event) => event.type === 'tool.requested' && event.tool.startsWith(`${name}__`),
    );
    expect(called).toMatchObject({ connector: 'yoke' });
    const question = events.find((event) => event.type === 'approval.required');
    expect(question?.approval).toMatchObject({ source: 'gateway', connector: name });
    const callId = called?.type === 'tool.requested' ? called.callId : '';
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool.completed', callId, ok: true }));
  });

  it.runIf(process.env['HOSTED_PORT'] === '1')('opens a port of the machine', async () => {
    const port = 8123;
    const marker = `marker-${String(randomInt(1_000_000_000))}`;
    // Node.js comes with the runtime. `setsid` lets the server outlive the terminal that starts it.
    const program =
      `const a=Buffer.alloc(5e6,"${marker} ");require("http").createServer((q,s)=>s.end(q.url==="/large"?a:"${marker}"))` +
      `.listen(${String(port)},"127.0.0.1")`;
    await inTerminal(
      conversation(),
      `setsid "$(ls -d /opt/yoke/node-*/bin/node | head -1)" -e '${program}' >/dev/null 2>&1 </dev/null & sleep 2`,
    );
    const page = await timed('a page through the port', () => throughPort(port, get('/')));
    report(`the page: ${JSON.stringify(page.answer.toString())}, ended: ${page.ended}`);
    expect(page.answer.toString()).toMatch(/^HTTP\/1\.1 200 OK/);
    expect(page.answer.toString()).toContain(marker);

    const { answer } = await timed('5 MB through the port', () => throughPort(port, get('/large')));
    const body = answer.subarray(answer.indexOf('\r\n\r\n') + 4);
    const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');
    expect(body.length).toBe(5e6);
    expect(sha256(body)).toBe(sha256(Buffer.alloc(5e6, `${marker} `)));

    const nobody = await throughPort(port + 1, get('/'));
    report(`a port where nothing listens: ${nobody.ended}`);
    expect(nobody).toMatchObject({ ended: 'refused_by_machine', answer: Buffer.alloc(0) });
  });

  // By how such tokens begin, because the token itself must not be typed into a terminal. The file that
  // is made first shows that the search finds one.
  it.runIf(harness === 'claude-code')('leaves no token on the disk between turns', async () => {
    const shown = await inTerminal(
      conversation(),
      // Some shells mark the start of the output with an escape sequence, which must not touch a result.
      `echo; printf 'sk-ant-%s' control-00000000 > ~/control; ` +
        `grep -rlE 'sk-ant-[a-z0-9]+-[A-Za-z0-9_-]{8}' ~ /tmp /var/lib/yoke /var/log 2>/dev/null | sed 's/^/found:/'; rm ~/control`,
    );
    const found = [...shown.matchAll(/^found:(.+?)\r?$/gm)].map(([, file]) => file);
    report(`files with something like a token: ${JSON.stringify(found)}`);
    expect(found).toEqual([expect.stringMatching(/\/control$/)]);
  });

  it.each(PAUSES)('goes idle, and remembers on return after %i more seconds', async (seconds) => {
    const before = await machine();
    await until('the machine to go idle', IDLE + 240, async () => {
      await sleep(1_000);
      const status = (await machine())?.status;
      return status === 'paused' || status === 'destroyed';
    });
    const idle = await machine();
    report(`idle: machine ${String(idle?.generation)} is ${String(idle?.status)}`);
    await sleep(seconds * 1_000);
    const answer = await say(
      `turn after idling and ${String(seconds)} s`,
      'Without any tools: which two numbers did I ask you to multiply? Reply with both numbers only.',
    );
    expect(answer.replace(/[,._]/g, '')).toContain(String(a));
    report(
      `machine generation ${String(before?.generation)} before, ${String((await machine())?.generation)} after`,
    );
  });

  it.runIf(UPGRADE)('continues the conversation after an upgrade of the installation', async () => {
    const talk = conversation();
    const before = await machine();
    const answers = () =>
      person.fetch('/me', { signal: AbortSignal.timeout(5_000) }).then(
        ({ ok }) => ok,
        () => false,
      );
    report('READY FOR THE UPGRADE: run install.sh now');
    await until('the installation to go down', 600, async () => !(await answers()));
    const down = performance.now();
    report('it is down');
    await until('the installation to come back', 600, answers);
    report(`it is back after ${((performance.now() - down) / 1000).toFixed(1)} s`);
    // As the page does. The events before this one are read again.
    talk.stream.close();
    session = await Conversation.reopen(person, talk.id);
    const answer = await say(
      'turn after the upgrade',
      'Without any tools: which two numbers did I ask you to multiply first? Reply with both numbers only.',
    );
    expect(answer.replace(/[,._]/g, '')).toContain(String(a));
    const after = await machine();
    report(`machine generation ${String(before?.generation)} before, ${String(after?.generation)} after`);
    expect(after?.generation).toBe(before?.generation);
  });

  it('ends, and its machine is gone', async () => {
    const ended = await timed('end until destroyed', async () => {
      const view = await conversation().end();
      await machineToBe('destroyed', 280);
      return view;
    });
    expect(ended.status).toBe('archived');
  });

  it('never shows a credential to the browser', () => {
    const values = Object.values(providers[kind]?.().credentials ?? {}) as string[];
    for (const value of [...values, login()]) {
      expect(person.received.some((text) => text.includes(value))).toBe(false);
    }
  });
});
