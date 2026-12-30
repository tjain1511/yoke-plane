import { randomUUID } from 'node:crypto';
import { Attachment, ErrorEnvelope } from '@yoke/contracts';
import { pngImage } from '@yoke/testing/images';
import { describe, expect, it } from 'vitest';
import { Browser } from '../support/browser.ts';
import { ORG } from '../support/conversation.ts';

// Webhooks and the MCP endpoint are reached at the address of the web app. A path that is not
// forwarded would answer with the page of the app or a refusal of the server in between.
describe.each([
  ['the development server', 'http://127.0.0.1:5173'],
  ['nginx as in the production image', 'http://web-nginx:8080'],
])('%s', (_name, address) => {
  const post = (path: string) =>
    fetch(`${address}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

  it('lets an image of several megabytes through to the api', async () => {
    const member = await Browser.signIn('member');
    const file = new Uint8Array(pngImage(40, 30, { padding: 5_000_000 }));
    const path = `${ORG}/attachments`;
    const response = await member.fetch(path, { method: 'POST', file, at: address });
    expect(response.status).toBe(201);
    const image = Attachment.parse(await response.json());
    expect(image.bytes).toBe(file.length);
    const removed = await member.fetch(`${path}/${image.id}`, { method: 'DELETE', at: address });
    expect(removed.status).toBe(204);
  });

  it('forwards webhooks to the api, which knows no such one', async () => {
    const response = await post(`/hooks/v1/${randomUUID()}`);
    expect(response.status).toBe(401);
    expect(ErrorEnvelope.parse(await response.json()).error.code).toBe('signature_invalid');
  });

  it('forwards the MCP endpoint to the api, which wants a token', async () => {
    const response = await post('/mcp/v1/manage');
    expect(response.status).toBe(401);
    expect(ErrorEnvelope.parse(await response.json()).error.code).toBe('unauthenticated');
  });
});
