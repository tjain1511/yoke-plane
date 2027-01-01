// AWS IAM Identity Center, as a service of the stack. The second port is for the tests.
import { createServer } from 'node:http';
import { startFakeAwsSso } from '@yoke/testing/aws-sso';

const { PORT, CONTROL_PORT, MARK = '' } = process.env;
const sso = await startFakeAwsSso({ host: '0.0.0.0', port: Number(PORT), mark: MARK });
// The person in the browser allows every request.
sso.decision = 'confirms';

const control = createServer((request, response) => {
  if (request.url === '/end') sso.signOutEverybody();
  response.writeHead(204).end();
}).listen(Number(CONTROL_PORT), '0.0.0.0');

process.on('SIGTERM', () => {
  control.close();
  control.closeAllConnections();
  void sso.close();
});
