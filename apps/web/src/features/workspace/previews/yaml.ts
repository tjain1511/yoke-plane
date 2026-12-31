import { parseAllDocuments } from 'yaml';

/** Several documents in one file become a list. Its limit on aliases keeps a small file from growing huge. */
export function readYaml(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    const documents = parseAllDocuments(text);
    if (documents.some(({ errors }) => errors.length > 0)) return { ok: false };
    const values = documents.map((document) => document.toJS({ maxAliasCount: 100 }) as unknown);
    return { ok: true, value: values.length === 1 ? values[0] : values };
  } catch {
    return { ok: false };
  }
}
