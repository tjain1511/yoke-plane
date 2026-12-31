import { buttonVariants } from '@yoke/ui';
import { Download, FileQuestion } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatBytes } from '../../../lib/format.ts';
import { nameOf } from '../paths.ts';
import { typeName } from './kinds.ts';
import type { PreviewedFile } from './preview-types.ts';

/** In place of what cannot be shown: what it is, and how to get it. */
export function FileCard({ file, children }: { file: PreviewedFile; children: ReactNode }) {
  const { path, bytes, downloadUrl } = file;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-auto p-6 text-center">
      <FileQuestion aria-hidden className="size-6 text-muted-foreground" />
      <div className="grid max-w-sm gap-1.5">
        <p className="text-sm font-medium wrap-anywhere">{nameOf(path)}</p>
        <p className="text-xs text-muted-foreground">
          {typeName(file)} · {formatBytes(bytes)}
        </p>
        <p className="text-sm text-muted-foreground">
          {children}
          {downloadUrl === null && ' It is larger than the settings let through.'}
        </p>
      </div>
      {downloadUrl !== null && (
        <a href={downloadUrl} download={nameOf(path)} className={buttonVariants({ variant: 'outline' })}>
          <Download aria-hidden />
          Download it
        </a>
      )}
    </div>
  );
}
