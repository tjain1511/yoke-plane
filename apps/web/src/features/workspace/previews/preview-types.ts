import type { PreviewTarget } from '@yoke/contracts';
import type { FileType } from './kinds.ts';

/** A file as the previews need it, wherever it is kept. */
export interface PreviewedFile extends FileType {
  bytes: number;
  /** Null for what is not text, or is not here. */
  text: string | null;
  /** The text is all of it. */
  complete: boolean;
  /** Where the browser gets the content from, and the same to save it. Null: the settings do not let it through. */
  url: string | null;
  downloadUrl: string | null;
  target: PreviewTarget;
  /** Changes with the content, when that is known. */
  version: string | null;
}
