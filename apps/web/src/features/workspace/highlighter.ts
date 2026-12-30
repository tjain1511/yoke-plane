import { common, createLowlight } from 'lowlight';

/** Loaded only when a file is on the screen. */
const lowlight = createLowlight(common);

export interface Token {
  text: string;
  /** What highlight.js calls it, for example `keyword`. */
  kind: string | null;
}

type Node = ReturnType<typeof lowlight.highlight>['children'][number];

/** Every line of a text as its coloured pieces. */
export function highlightLines(text: string, language: string): Token[][] {
  const lines: Token[][] = [[]];
  const visit = (node: Node, kind: string | null) => {
    if (node.type === 'text') {
      for (const [index, piece] of node.value.split('\n').entries()) {
        if (index > 0) lines.push([]);
        if (piece !== '') lines.at(-1)?.push({ text: piece, kind });
      }
    } else if (node.type === 'element') {
      const [name] = (node.properties['className'] ?? []) as string[];
      for (const child of node.children) visit(child, name?.replace(/^hljs-/, '') ?? kind);
    }
  };
  for (const child of lowlight.highlight(language, text).children) visit(child, null);
  return lines;
}

export const knows = (language: string) => lowlight.registered(language);
