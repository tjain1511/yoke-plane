// Runs what the integration tests send, as root. Only for containers of the gate, which publish no port.
import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';

createServer((request, response) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    if (request.method !== 'POST') {
      response.end('ready');
      return;
    }
    const { command, env, timeoutMs } = JSON.parse(Buffer.concat(chunks).toString());
    const options = { env: { PATH: process.env.PATH, ...env }, timeout: timeoutMs };
    execFile('sh', ['-c', command], options, (error, stdout, stderr) => {
      const exitCode = error ? (typeof error.code === 'number' ? error.code : null) : 0;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ exitCode, stdout, stderr }));
    });
  });
}).listen(8099);
