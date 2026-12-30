import { once } from 'node:events';
import { connect, createServer, type Server } from 'node:net';

/** Where a browser on the developer's machine finds the services, and their names in the network. */
const FORWARDED = [
  { port: 5173, host: 'web' },
  { port: 5556, host: 'idp' },
] as const;

/**
 * Makes this container look like the developer's machine, where the web app and the identity provider
 * are on localhost. Sign-in then follows the real redirects, with nothing rewritten.
 */
export default async function setup(): Promise<() => void> {
  const servers = await Promise.all(FORWARDED.map(forward));
  return () => {
    for (const server of servers) server.close();
  };
}

async function forward({ port, host }: (typeof FORWARDED)[number]): Promise<Server> {
  const server = createServer((client) => {
    const service = connect(port, host);
    client.pipe(service).pipe(client);
    // Either end going away ends both, so the api notices a browser that left.
    client.on('close', () => service.destroy()).on('error', () => service.destroy());
    service.on('close', () => client.destroy()).on('error', () => client.destroy());
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
