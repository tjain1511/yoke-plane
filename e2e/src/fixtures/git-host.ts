// A git host with people, an App and a private repository, as a service of the stack. The second port is
// for the tests.
import { createServer } from 'node:http';
import { startGitHostFixture } from '@yoke/testing/git-host';

const { PORT, CONTROL_PORT, PUBLIC_URL = '', REDIRECT_URI = '', MARK = '' } = process.env;
const fixture = await startGitHostFixture({
  host: '0.0.0.0',
  port: Number(PORT),
  publicUrl: PUBLIC_URL,
  mark: MARK,
});
fixture.addPerson('ada', 'Ada Example');
await fixture.addRepository({
  fullName: 'acme/web',
  private: true,
  files: { 'README.md': 'the readme of acme/web\n' },
  branches: ['feature/checkout'],
  readers: ['ada'],
  writers: ['ada'],
});
fixture.addApp({
  clientId: 'e2e-client',
  clientSecret: `${MARK}-client-secret`,
  slug: 'e2e-app',
  redirectUri: REDIRECT_URI,
  installedOn: ['acme/web'],
  contents: 'write',
});

const control = createServer((request, response) => {
  if (request.url === '/expire') fixture.expireTokens();
  const merged = /^\/merge\/(\d+)$/.exec(request.url ?? '')?.[1];
  if (merged !== undefined) {
    fixture.changePullRequest('acme/web', Number(merged), { state: 'merged', checks: 'passing' });
  }
  response.setHeader('content-type', 'application/json');
  const { counts, gitRequests } = fixture;
  response.end(JSON.stringify({ counts, gitRequests, pullRequests: fixture.pullRequests('acme/web') }));
}).listen(Number(CONTROL_PORT), '0.0.0.0');

process.on('SIGTERM', () => {
  control.close();
  control.closeAllConnections();
  void fixture.close();
});
