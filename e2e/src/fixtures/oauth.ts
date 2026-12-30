// An MCP server that people sign in to, as a service of the stack. The second port is for the tests.
import { createServer } from 'node:http';
import { startOAuthFixture } from '@yoke/testing/oauth';

const { PORT, CONTROL_PORT, PUBLIC_URL = '', MARK = '' } = process.env;
const fixture = await startOAuthFixture({
  host: '0.0.0.0',
  port: Number(PORT),
  publicUrl: PUBLIC_URL,
  mark: MARK,
});

const control = createServer((request, response) => {
  if (request.url === '/expire') fixture.expireAccessTokens();
  if (request.url === '/end') fixture.endSignIns();
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify({ counts: fixture.counts, signIns: fixture.signIns() }));
}).listen(Number(CONTROL_PORT), '0.0.0.0');

process.on('SIGTERM', () => {
  control.close();
  control.closeAllConnections();
  void fixture.close();
});
