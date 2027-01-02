import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { STUB_SUMMARY } from './model-stub.ts';

const Request = z.object({
  tools: z.array(z.unknown()).optional(),
  contents: z.array(z.unknown()).optional(),
});

type Part = { text: string } | { functionCall: { name: string; args: object } } | { waitMs: number };

/**
 * A stand-in for the Gemini API that plays scripted replies. It lets the real Antigravity CLI run
 * its whole turn, tools and permissions included, without an account or quota.
 */
export class GeminiStub {
  /** One entry per request of the main agent. */
  replies: Part[][] = [];
  /** The same for subagents. Without any they take from those of the main agent. */
  agentReplies: Part[][] | undefined;
  readonly prompts: string[] = [];
  /** The whole of each request of the main agent, with what the CLI tells the model by itself. */
  readonly requests: string[] = [];
  /** The requests for a summary of the conversation. */
  readonly compactions: string[] = [];
  /** How much the model says it had to read. Near its limit the CLI compacts. */
  tokens = 10;
  #server: Server | undefined;

  async start(): Promise<string> {
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        void this.#reply(Buffer.concat(chunks).toString('utf8'), response);
      });
    });
    this.#server = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  }

  stop(): void {
    this.#server?.closeAllConnections();
    this.#server?.close();
  }

  async #reply(body: string, response: import('node:http').ServerResponse): Promise<void> {
    const request = Request.parse(JSON.parse(body || '{}'));
    this.prompts.push(JSON.stringify(request.contents ?? []));
    const compacts = JSON.stringify(request.contents?.at(-1) ?? null).includes('in <summary></summary> tags');
    if (compacts) this.compactions.push(body);
    else if (request.tools?.length) this.requests.push(body);
    // Requests without tools are side tasks, such as naming the conversation.
    const ofAgent = this.agentReplies && !JSON.stringify(request.contents).includes('<USER_REQUEST>');
    const replies = ofAgent ? this.agentReplies : this.replies;
    const parts = compacts
      ? [{ text: `<summary>${STUB_SUMMARY}</summary>` }]
      : ((request.tools?.length ? replies?.shift() : undefined) ?? [{ text: 'nothing' }]);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [index, part] of parts.entries()) {
      if ('waitMs' in part) {
        await sleep(part.waitMs);
        continue;
      }
      const last = index === parts.length - 1;
      const candidate = {
        index: 0,
        content: { role: 'model', parts: [part] },
        ...(last && { finishReason: 'STOP' }),
      };
      const usageMetadata = {
        ...{ promptTokenCount: this.tokens, candidatesTokenCount: 2 },
        totalTokenCount: this.tokens + 2,
      };
      response.write(`data: ${JSON.stringify({ candidates: [candidate], usageMetadata })}\r\n\r\n`);
    }
    response.end();
  }
}
