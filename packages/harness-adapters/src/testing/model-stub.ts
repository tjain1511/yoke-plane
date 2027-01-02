import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** What a stand-in model answers with: words, or a call of one tool. `script` is for tools that take text. */
export type StubPart =
  | { compaction: string }
  | { text: string }
  | { tool: string; args: object }
  | { tool: string; script: string };
/** Decides about one request of the main agent, from everything that the CLI sent as text. */
export type StubModel = (sent: string) => StubPart[];

interface Vendor {
  /** Whether this is a request to the model, and not one beside it. */
  asks: (path: string) => boolean;
  reply: (response: ServerResponse, parts: readonly StubPart[], count: number, tokens: number) => void;
  /** Whether this asks for what the conversation is to be replaced by, and what to answer then. */
  compacts: (body: Record<string, unknown>) => boolean;
  summary: StubPart;
  /** Requests without tools are side tasks, such as naming the conversation. */
  hasTools: (body: Record<string, unknown>) => boolean;
}

const event = (response: ServerResponse, type: string, data: object) => {
  response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** What the stand-ins make of a conversation that is to be compacted. */
export const STUB_SUMMARY = 'STUB SUMMARY';

/** The Messages API, as Claude Code uses it. */
const ANTHROPIC: Vendor = {
  asks: (path) => path.startsWith('/v1/messages') && !path.includes('count_tokens'),
  hasTools: ({ tools }) => list(tools).length > 0,
  compacts: ({ messages }) => JSON.stringify(list(messages).at(-1) ?? null).includes('a <summary> block'),
  summary: { text: `<summary>${STUB_SUMMARY}</summary>` },
  reply: (response, parts, count, tokens) => {
    const usage = { input_tokens: tokens, output_tokens: 2 };
    event(response, 'message_start', {
      message: {
        ...{ id: `msg_${String(count)}`, type: 'message', role: 'assistant', model: 'claude-stub' },
        ...{ content: [], stop_reason: null, stop_sequence: null, usage },
      },
    });
    for (const [index, part] of parts.entries()) {
      if ('compaction' in part) continue;
      const isText = 'text' in part;
      const block = isText
        ? { type: 'text', text: '' }
        : { type: 'tool_use', id: `toolu_${String(count)}_${String(index)}`, name: part.tool, input: {} };
      event(response, 'content_block_start', { index, content_block: block });
      const delta = isText
        ? { type: 'text_delta', text: part.text }
        : { type: 'input_json_delta', partial_json: JSON.stringify('args' in part ? part.args : {}) };
      event(response, 'content_block_delta', { index, delta });
      event(response, 'content_block_stop', { index });
    }
    const stop_reason = parts.some((part) => 'tool' in part) ? 'tool_use' : 'end_turn';
    event(response, 'message_delta', { delta: { stop_reason, stop_sequence: null }, usage });
    event(response, 'message_stop', {});
  },
};

/** The Responses API, as Codex uses it. */
const OPENAI: Vendor = {
  asks: (path) => path.endsWith('/responses'),
  // Newer models are told about their tools in the conversation.
  hasTools: ({ tools, input }) =>
    list(tools).length > 0 || JSON.stringify(input ?? null).includes('"type":"additional_tools"'),
  compacts: ({ input }) =>
    list(input).some((item) => (item as { type?: string }).type === 'compaction_trigger'),
  // Only the vendor can read it.
  summary: { compaction: 'ENCRYPTED' },
  reply: (response, parts, count, tokens) => {
    const id = `resp_${String(count)}`;
    event(response, 'response.created', { response: { id } });
    for (const [index, part] of parts.entries()) {
      const name = `${String(count)}_${String(index)}`;
      const call = { call_id: `call_${name}`, name: 'tool' in part ? part.tool : '' };
      const item =
        'compaction' in part
          ? { type: 'compaction', id: `cmp_${name}`, encrypted_content: part.compaction }
          : 'text' in part
            ? {
                ...{ type: 'message', role: 'assistant', id: `msg_${name}` },
                content: [{ type: 'output_text', text: part.text }],
              }
            : 'script' in part
              ? { type: 'custom_tool_call', id: `ctc_${name}`, ...call, input: part.script }
              : { type: 'function_call', id: `fc_${name}`, ...call, arguments: JSON.stringify(part.args) };
      event(response, 'response.output_item.done', { output_index: index, item });
    }
    const usage = {
      ...{ input_tokens: tokens, input_tokens_details: null, output_tokens: 2 },
      ...{ output_tokens_details: null, total_tokens: tokens + 2 },
    };
    event(response, 'response.completed', { response: { id, usage } });
  },
};

const VENDORS = { anthropic: ANTHROPIC, openai: OPENAI };

/**
 * A stand-in for the model of a vendor. It lets the real CLI run whole turns, tools and permissions
 * included, without an account. For Gemini there is `GeminiStub`.
 */
export class ModelStub {
  /** What the main agent was sent, one text for each request. */
  readonly sent: string[] = [];
  /** The requests for a summary of the conversation. */
  readonly compactions: string[] = [];
  /** How much the model says it had to read. Near its limit the CLI compacts. */
  tokens = 10;
  /** Paths of requests that are not to the model. */
  readonly others: string[] = [];
  readonly #vendor: Vendor;
  readonly #model: StubModel;
  #count = 0;
  #server: Server | undefined;

  constructor(vendor: keyof typeof VENDORS, model: StubModel) {
    this.#vendor = VENDORS[vendor];
    this.#model = model;
  }

  async start(): Promise<string> {
    const server = createServer((request, response) => {
      this.#answer(request, response).catch(() => response.destroy());
    });
    this.#server = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  }

  stop(): void {
    this.#server?.closeAllConnections();
    this.#server?.close();
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const path = (request.url ?? '').split('?', 1)[0] ?? '';
    if (request.method !== 'POST' || !this.#vendor.asks(path)) {
      this.others.push(path);
      response.writeHead(404, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    const text = Buffer.concat(chunks).toString('utf8');
    const body = JSON.parse(text) as Record<string, unknown>;
    let parts: StubPart[] = [{ text: 'nothing' }];
    if (this.#vendor.compacts(body)) {
      this.compactions.push(text);
      parts = [this.#vendor.summary];
    } else if (this.#vendor.hasTools(body)) {
      this.sent.push(text);
      parts = this.#model(text);
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    this.#vendor.reply(response, parts, ++this.#count, this.tokens);
    response.end();
  }
}
