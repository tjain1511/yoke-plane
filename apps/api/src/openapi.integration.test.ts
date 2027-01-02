import { TokenScope } from '@yoke/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OPERATIONS, openApiDocument } from './openapi.ts';
import { startTestApi, type TestApi } from './testing/api.ts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api.close());

const refs = (value: unknown) =>
  [...JSON.stringify(value).matchAll(/"\$ref":"#\/([^"]+)"/g)].map(([, ref = '']) => ref);

describe('the OpenAPI document', () => {
  it('is public, and complete in itself', async () => {
    const response = await fetch(`${api.url}/api/v1/openapi.json`);
    expect(response.status).toBe(200);
    const document = (await response.json()) as Record<string, unknown>;
    expect(document).toEqual(openApiDocument());
    expect(document['openapi']).toBe('3.1.0');
    for (const ref of refs(document)) {
      const target = ref
        .split('/')
        .reduce<unknown>((at, name) => (at as Record<string, unknown> | undefined)?.[name], document);
      expect(target, ref).toBeDefined();
    }
    expect(JSON.stringify(document)).not.toMatch(/__shared|\$defs/);
  });

  it('describes routes that exist, with parameters and bodies from the contracts', () => {
    const { paths } = openApiDocument() as {
      paths: Record<string, Record<string, { parameters: { name: string }[]; requestBody?: unknown }>>;
    };
    for (const { method, path } of OPERATIONS) {
      const url = `/api/v1${path.replace(/\{(\w+)\}/g, ':$1')}`;
      const found = api.app.hasRoute({ method: method.toUpperCase(), url });
      expect(found, `${method} ${url}`).toBe(true);
    }
    const create = paths['/api/v1/orgs/{orgSlug}/sessions']?.['post'];
    expect(create?.requestBody).toEqual({
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateSession' } } },
    });
    expect(create?.parameters.map(({ name }) => name)).toEqual(['orgSlug', 'Idempotency-Key']);
  });

  it('says that pages are for browsers, and that the link to one leads elsewhere', () => {
    const { paths } = openApiDocument() as { paths: Record<string, Record<string, object>> };
    const pages = '/api/v1/orgs/{orgSlug}/sessions/{sessionId}/pages';
    const browser = { security: [{ browser: [] }] };
    expect(paths[pages]?.['post']).toMatchObject({
      ...browser,
      responses: {
        201: { content: { 'application/json': { schema: { $ref: '#/components/schemas/AccessGrant' } } } },
      },
    });
    const open = paths['/api/v1/pages/{name}']?.['get'];
    expect(open).toMatchObject({ ...browser, responses: { 303: { headers: { Location: {} } } } });
    expect(open).not.toHaveProperty('responses.303.content');
  });

  it('names a scope that exists for whatever tokens can do', () => {
    const used = new Set(OPERATIONS.flatMap(({ scope }) => scope ?? []));
    expect(TokenScope.options.filter((scope) => !used.has(scope))).toEqual([
      // Changes what the listing of sessions and a session's routes show.
      'session.read_all',
      // Changes which sessions the routes for deleting take.
      'session.delete_all',
    ]);
  });
});
