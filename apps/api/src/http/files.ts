import type { FastifyReply } from 'fastify';

/** Should a browser ever take the bytes for something else than they are, it can do nothing with them. */
export const INERT = {
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; sandbox",
  'cross-origin-resource-policy': 'same-origin',
} as const;

/** The only types that a browser is told. Anything else is bytes to save, whatever it is. */
const SHOWN = new Set([
  ...['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'application/pdf'],
  ...['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg'],
  ...['audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/webm', 'audio/flac'],
]);
export const canBeShown = (mediaType: string): boolean => SHOWN.has(mediaType);

/** In a tab of its own the player of the browser is a page that loads the file once more. */
const PLAYED = {
  ...INERT,
  'content-security-policy': "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
} as const;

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
    ...(inline && /^(?:audio|video)\//.test(mediaType) ? PLAYED : INERT),
    'content-type': inline ? mediaType : 'application/octet-stream',
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="file"; filename*=UTF-8''${encoded}`,
  });
}
