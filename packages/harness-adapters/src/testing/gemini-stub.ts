import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';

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
    if (request.tools?.length) this.requests.push(body);
    // Requests without tools are side tasks, such as naming the conversation.
    const ofAgent = this.agentReplies && !JSON.stringify(request.contents).includes('<USER_REQUEST>');
    const replies = ofAgent ? this.agentReplies : this.replies;
    const parts = (request.tools?.length ? replies?.shift() : undefined) ?? [{ text: 'nothing' }];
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
      const usageMetadata = { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 };
      response.write(`data: ${JSON.stringify({ candidates: [candidate], usageMetadata })}\r\n\r\n`);
    }
    response.end();
  }
}
