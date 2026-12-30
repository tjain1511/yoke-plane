import { createServer } from 'node:http';

// Another system that receives events, as small as it can be. Keeps what it was sent, for the tests
// to look at. A path that starts with /flaky fails the first time for each event.

interface Received {
  path: string;
  headers: Record<string, unknown>;
  body: string;
  status: number;
}
const received: Received[] = [];
const seen = new Set<string>();

const server = createServer((request, response) => {
  const path = request.url ?? '/';
  if (request.method === 'GET') {
    const answer = path === '/healthz' ? { status: 'ok' } : received;
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    return;
  }
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const event = `${path} ${String(request.headers['yoke-event-id'])}`;
    const status = path.startsWith('/flaky') && !seen.has(event) ? 503 : 204;
    seen.add(event);
    received.push({ path, headers: request.headers, body: Buffer.concat(chunks).toString('utf8'), status });
    response.writeHead(status).end();
  });
});
server.listen(Number(process.env['PORT'] ?? 8718));
process.on('SIGTERM', () => {
  server.close();
  server.closeAllConnections();
});
