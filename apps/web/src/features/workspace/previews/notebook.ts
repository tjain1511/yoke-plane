import { z } from 'zod';

/** Text is written as one string or as its lines. */
const Text = z
  .union([z.string(), z.array(z.string())])
  .transform((text) => (typeof text === 'string' ? text : text.join('')));
const Data = z.record(z.string(), z.unknown());

const Output = z.union([
  z.object({ output_type: z.literal('stream'), name: z.string().catch('stdout'), text: Text }),
  z.object({ output_type: z.enum(['display_data', 'execute_result']), data: Data }),
  z.object({
    output_type: z.literal('error'),
    ename: z.string().catch('Error'),
    evalue: z.string().catch(''),
    traceback: z.array(z.string()).catch([]),
  }),
]);
const Cell = z.object({
  cell_type: z.enum(['markdown', 'code', 'raw']),
  source: Text,
  execution_count: z.number().nullish(),
  /** One that nobody knows is left out, not the notebook. */
  outputs: z.array(Output.nullable().catch(null)).optional(),
});
const Notebook = z.object({
  cells: z.array(Cell.nullable().catch(null)),
  metadata: z.object({ language_info: z.object({ name: z.string() }).optional().catch(undefined) }).catch({}),
});

/** One thing that a cell has shown, in the form of it that can be shown here. */
export type Shown =
  | { kind: 'text' | 'error' | 'markdown'; text: string }
  | { kind: 'picture'; url: string }
  | { kind: 'nothing'; type: string };
export interface NotebookCell {
  kind: 'markdown' | 'code' | 'raw';
  source: string;
  count: number | null;
  outputs: Shown[];
}

const PICTURES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** HTML of an output is never drawn in the page of the product. There is almost always a text beside it. */
function ofData(data: Record<string, unknown>): Shown {
  const textOf = (type: string) => {
    const text = Text.safeParse(data[type]);
    return text.success ? text.data : undefined;
  };
  for (const type of PICTURES) {
    const content = textOf(type)?.replaceAll(/\s/g, '');
    if (content && /^[\w+/]+=*$/.test(content)) {
      return { kind: 'picture', url: `data:${type};base64,${content}` };
    }
  }
  const drawing = textOf('image/svg+xml');
  // As an image it can neither run anything nor load anything.
  if (drawing !== undefined) {
    return { kind: 'picture', url: `data:image/svg+xml,${encodeURIComponent(drawing)}` };
  }
  const markdown = textOf('text/markdown');
  if (markdown !== undefined) return { kind: 'markdown', text: markdown };
  const plain = textOf('text/plain');
  if (plain !== undefined) return { kind: 'text', text: plain };
  return { kind: 'nothing', type: Object.keys(data)[0] ?? 'nothing' };
}

/** Null for what is no notebook of the format that is in use since 2013 (version 4). */
export function readNotebook(text: string): { cells: NotebookCell[]; language: string } | null {
  let stored: unknown;
  try {
    stored = JSON.parse(text);
  } catch {
    return null;
  }
  const notebook = Notebook.safeParse(stored);
  if (!notebook.success) return null;
  const { cells, metadata } = notebook.data;
  return {
    language: metadata.language_info?.name ?? 'python',
    cells: cells.flatMap((cell) =>
      cell === null
        ? []
        : {
            kind: cell.cell_type,
            source: cell.source,
            count: cell.execution_count ?? null,
            outputs: (cell.outputs ?? []).flatMap((output): Shown[] => {
              if (output === null) return [];
              if (output.output_type === 'stream') return [{ kind: 'text', text: output.text }];
              if (output.output_type !== 'error') return [ofData(output.data)];
              const { ename, evalue, traceback } = output;
              const said = traceback.length > 0 ? traceback.join('\n') : `${ename}: ${evalue}`;
              return [{ kind: 'error', text: said }];
            }),
          },
    ),
  };
}
