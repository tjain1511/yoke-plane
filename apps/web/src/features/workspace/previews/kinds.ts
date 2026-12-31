import type { FileKind } from '@yoke/contracts';
import { hasColours } from './ansi.ts';

/** Ways to show a file besides its text. */
export type PreviewKind =
  | 'markdown'
  | 'page'
  | 'drawing'
  | 'picture'
  | 'document'
  | 'video'
  | 'audio'
  | 'table'
  | 'tree'
  | 'notebook'
  | 'log'
  | 'none';

export interface FileType {
  path: string;
  kind: FileKind;
  mediaType: string;
}

const BY_NAME: [RegExp, PreviewKind][] = [
  [/\.html?$/i, 'page'],
  [/\.svg$/i, 'drawing'],
  [/\.[ct]sv$/i, 'table'],
  [/\.(?:json|ya?ml)$/i, 'tree'],
  [/\.ipynb$/i, 'notebook'],
];

/** Null: it is text, and only that. `text` is needed to know a log with colours. */
export function previewOf({ path, kind, mediaType }: FileType, text: string | null): PreviewKind | null {
  if (kind === 'markdown') return 'markdown';
  if (kind === 'image') return 'picture';
  if (kind === 'pdf') return 'document';
  if (kind === 'binary') {
    if (mediaType.startsWith('video/')) return 'video';
    return mediaType.startsWith('audio/') ? 'audio' : 'none';
  }
  const named = BY_NAME.find(([name]) => name.test(path))?.[1];
  return named ?? (text !== null && hasColours(text) ? 'log' : null);
}

/** Whether the text of it can be read as well. */
export const hasText = ({ kind }: Pick<FileType, 'kind'>) => kind === 'text' || kind === 'markdown';

/** Settings are mostly read as they are written; the tree is there for whoever wants it. */
export const beginsWithSource = (path: string) => /\.(?:json|ya?ml)$/i.test(path);

const OFFICE: [RegExp, string][] = [
  [/\.(?:docx?|odt|rtf)$/i, 'Text document'],
  [/\.(?:xls[xm]?|ods)$/i, 'Spreadsheet'],
  [/\.(?:pptx?|odp)$/i, 'Slides'],
  [/\.(?:zip|tar|t?gz|bz2|xz|7z|rar)$/i, 'Archive'],
];
export const typeName = ({ path, mediaType }: FileType): string =>
  OFFICE.find(([name]) => name.test(path))?.[1] ??
  (mediaType === 'application/octet-stream' ? 'Binary file' : mediaType);

/** Where a tab of its own leads: to a preview apart from the product, to the file, or to neither. */
export function canBeOpened(preview: PreviewKind | null): 'preview' | 'itself' | null {
  if (preview === 'page' || preview === 'drawing') return 'preview';
  return ['picture', 'document', 'video', 'audio'].includes(preview ?? '') ? 'itself' : null;
}
