import { Socket } from 'node:net';

/** Less than the time a hook of a test has, so that this is printed before the runner gives up. */
const SLOW_MS = 10_000;

/**
 * Waits for a step of a teardown. When it takes long, prints what the process still has open, so that a
 * test file that hangs at its end says why.
 */
export async function teardownStep(
  name: string,
  step: Promise<unknown>,
  { slowMs = SLOW_MS, print = console.error }: { slowMs?: number; print?: (text: string) => void } = {},
): Promise<void> {
  const started = performance.now();
  const timer = setTimeout(() => {
    print(
      `teardown: ${name} takes longer than ${String(slowMs)} ms. Still open:\n${openHandles().join('\n')}`,
    );
  }, slowMs);
  try {
    await step;
  } finally {
    clearTimeout(timer);
  }
  const ms = performance.now() - started;
  if (ms > slowMs) print(`teardown: ${name} ended after ${String(Math.round(ms))} ms`);
}

/** One line for each socket, and how many there are of everything else. Shows no content. */
export function openHandles(): string[] {
  // Not documented, and the only thing that knows the sockets behind the names of `getActiveResourcesInfo`.
  const { _getActiveHandles } = process as unknown as { _getActiveHandles?: () => object[] };
  const sockets = (_getActiveHandles?.call(process) ?? []).filter((handle) => handle instanceof Socket);
  const counts = new Map<string, number>();
  for (const kind of process.getActiveResourcesInfo()) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return [
    ...sockets.filter(({ remotePort }) => remotePort !== undefined).map(describeSocket),
    [...counts].map(([kind, count]) => `${String(count)} ${kind}`).join(', '),
  ];
}

function describeSocket(socket: Socket): string {
  const { localPort, remoteAddress, remotePort, bytesRead, bytesWritten } = socket;
  // Of a server, and which request it answers now.
  const { server, _httpMessage: answering } = socket as {
    server?: object | null;
    _httpMessage?: { req?: { method?: string; url?: string } } | null;
  };
  const { method, url } = answering?.req ?? {};
  // Addresses may hold a token.
  const request = url === undefined ? '' : `, answers ${method ?? ''} ${url.split('?', 1)[0] ?? ''}`;
  const from = server
    ? `port ${String(localPort)} from ${String(remotePort)}`
    : `to ${remoteAddress ?? ''}:${String(remotePort)}`;
  const silent = server && bytesRead === 0 ? ', never sent a request' : '';
  return `socket ${from}, ${String(bytesRead)} bytes read, ${String(bytesWritten)} written${request}${silent}`;
}
