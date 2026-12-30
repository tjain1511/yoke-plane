import type { ServerResponse } from 'node:http';
import type { AccessEndReason } from '@yoke/contracts';

interface Message {
  title: string;
  text: string;
  /** Whether another try can help. */
  retry?: boolean;
}

/** One answer for every reason, so that nothing can be learnt by trying. */
export const NOT_YOURS: Message = {
  title: 'This page is not open here',
  text: 'It was closed, its time is over, or it was opened in another browser. Open it again from the Ports panel of the session.',
};

/** Why the machine gave no answer. */
export function whyNoAnswer(reason: AccessEndReason | undefined, port: number | null): Message {
  switch (reason) {
    case 'refused_by_machine':
      return {
        title: `Nothing answers on port ${String(port)}`,
        text: 'Start a server on the machine that listens on 127.0.0.1 or on all addresses, then try again.',
        retry: true,
      };
    case 'machine_unreachable':
      return {
        title: 'The machine could not be reached',
        text: 'It did not open its side of the connection, or lost it.',
        retry: true,
      };
    case undefined:
      return {
        title: `Port ${String(port)} gave no complete answer`,
        text: 'What listens there closed the connection, or does not speak HTTP.',
        retry: true,
      };
    case 'platform_unavailable':
      return { title: 'The platform is restarting', text: 'Try again in a moment.', retry: true };
    default:
      return NOT_YOURS;
  }
}

/** A small page of the platform's own. All of it is fixed text. */
export function messagePage(response: ServerResponse, status: number, message: Message): void {
  const { title, text, retry = false } = message;
  const body = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title>
<style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem}h1{font-size:1.25rem}</style>
<main><h1>${title}</h1><p>${text}</p>${retry ? '<p><a href="">Try again</a></p>' : ''}</main></html>`;
  response
    .writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      'cache-control': 'no-store',
    })
    .end(body);
}
