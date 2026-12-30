import type { FastifyReply } from 'fastify';

/** Should a browser ever take the bytes for something else than they are, it can do nothing with them. */
export const INERT = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox",
  'cross-origin-resource-policy': 'same-origin',
} as const;

/** The only types that a browser is told. Anything else is bytes to save, whatever it is. */
const SHOWN = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf']);
export const canBeShown = (mediaType: string): boolean => SHOWN.has(mediaType);

/** For a file with a name that anybody can have chosen. */
export function sendAs(
  reply: FastifyReply,
  { name, mediaType, download }: { name: string; mediaType: string; download: boolean },
): void {
  const inline = !download && canBeShown(mediaType);
  const encoded = encodeURIComponent(name.replaceAll(/\p{Surrogate}/gu, '\uFFFD')).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  reply.headers({
    ...INERT,
    'content-type': inline ? mediaType : 'application/octet-stream',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="file"; filename*=UTF-8''${encoded}`,
  });
}
