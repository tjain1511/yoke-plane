import type { Attachment } from '@yoke/contracts';

/** Drawn here, so that the demo has a picture without loading one. */
const SCREENSHOT = `data:image/svg+xml,${encodeURIComponent(`
  <svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" font-family="sans-serif">
    <rect width="640" height="400" fill="#f4f4f5"/>
    <rect x="170" y="60" width="300" height="280" rx="12" fill="#fff" stroke="#d4d4d8"/>
    <text x="200" y="110" font-size="22" fill="#18181b">Sign in</text>
    <rect x="200" y="135" width="240" height="36" rx="6" fill="#fff" stroke="#a1a1aa"/>
    <rect x="200" y="185" width="240" height="36" rx="6" fill="#fff" stroke="#dc2626"/>
    <text x="200" y="244" font-size="13" fill="#dc2626">Wrong password</text>
    <rect x="200" y="264" width="240" height="40" rx="6" fill="#18181b"/>
    <text x="320" y="289" font-size="15" fill="#fff" text-anchor="middle">Continue</text>
  </svg>`)}`;

export const DEMO_IMAGE: Attachment = {
  ...{ id: '00000000-0000-4000-8040-000000000001', name: 'sign-in-page.png', mediaType: 'image/png' },
  ...{ bytes: 48_213, width: 640, height: 400 },
};

/** Keeps uploads in the memory of the page. */
export function createDemoImages() {
  const uploads = new Map([[DEMO_IMAGE.id, { attachment: DEMO_IMAGE, url: SCREENSHOT }]]);

  async function upload(file: Blob, name: string) {
    const { width, height } = await createImageBitmap(file);
    const attachment = {
      ...{ id: crypto.randomUUID(), name, mediaType: file.type as Attachment['mediaType'] },
      ...{ bytes: file.size, width, height },
    };
    uploads.set(attachment.id, { attachment, url: URL.createObjectURL(file) });
    return Response.json(attachment, { status: 201 });
  }

  return {
    find: (ids: readonly string[] = []) => ids.flatMap((id) => uploads.get(id)?.attachment ?? []),
    urlOf: (id: string) => uploads.get(id)?.url ?? '',
    route: async ({ method, body }: RequestInit, { pathname, searchParams }: URL): Promise<Response> => {
      if (method === 'POST' && body instanceof Blob) {
        try {
          return await upload(body, searchParams.get('name') ?? 'image');
        } catch {
          const error = { code: 'image_type_not_supported', message: 'this is not an image' };
          return Response.json({ error }, { status: 415 });
        }
      }
      uploads.delete(pathname.split('/').at(-1) ?? '');
      return new Response(null, { status: 204 });
    },
  };
}
