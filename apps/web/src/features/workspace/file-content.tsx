import { Skeleton } from '@yoke/ui';
import { useCallback, useState } from 'react';
import { useBlob } from '../../api/workspace-queries.ts';
import { Markdown } from '../chat/markdown.tsx';
import { CodeView } from './code-view.tsx';
import { TextFolderContext } from './open-workspace.ts';
import { Failed, Quiet } from './parts.tsx';
import { directoryOf } from './paths.ts';
import { FileCard } from './previews/file-card.tsx';
import { previewOf } from './previews/kinds.ts';
import { LogPreview } from './previews/log-preview.tsx';
import { MediaPreview } from './previews/media-preview.tsx';
import { NotebookPreview } from './previews/notebook-preview.tsx';
import { PagePreview } from './previews/page-preview.tsx';
import type { PreviewedFile } from './previews/preview-types.ts';
import { Scrolled } from './previews/scroll-area.tsx';
import { TablePreview } from './previews/table-preview.tsx';
import { TreePreview } from './previews/tree-preview.tsx';

interface FileContentProps {
  file: PreviewedFile;
  /** Text as it is written, also when there is a nicer way to show it. */
  source: boolean;
  wrap: boolean;
  /** Where to begin to read. */
  line?: number | null;
}

/** What is in a file, as people read it. */
export function FileContent({ file, source, wrap, line = null }: FileContentProps) {
  const { path, text, url, complete } = file;
  const preview = previewOf(file, text);
  const code = text === null ? null : <CodeView path={path} text={text} wrap={wrap} line={line} />;
  // A server has all of it, so it needs no text here.
  if (preview === 'page' && !source && file.kind !== 'binary' && file.bytes > 0) {
    return <PagePreview file={file} />;
  }
  switch (preview) {
    case 'none':
      return (
        <FileCard file={file}>There is no preview for it. Download it to open it on your computer.</FileCard>
      );
    case 'video':
    case 'audio':
      return <MediaPreview file={file} kind={preview} />;
    case 'picture':
    case 'document':
      if (url === null) return <FileCard file={file}>This is too large to show here.</FileCard>;
      return preview === 'picture' ? <Picture path={path} url={url} /> : <Pages path={path} url={url} />;
  }
  if (text === null) return null;
  if (text === '') return <Quiet>This file is empty.</Quiet>;
  if (source || preview === null) return code;
  // These make no sense without their end.
  if (!complete && ['tree', 'notebook', 'drawing'].includes(preview)) {
    return (
      <>
        <Quiet>Only the beginning of this file is here, so this is its text.</Quiet>
        {code}
      </>
    );
  }
  switch (preview) {
    case 'markdown':
      return (
        <Scrolled path={path}>
          <div className="mx-auto grid max-w-3xl gap-3 p-6 text-sm leading-relaxed wrap-anywhere max-md:p-4">
            <TextFolderContext value={directoryOf(path)}>
              <Markdown text={text} />
            </TextFolderContext>
          </div>
        </Scrolled>
      );
    case 'drawing':
      // As an image, a drawing can neither run anything nor load anything.
      return <Picture path={path} url={`data:image/svg+xml,${encodeURIComponent(text)}`} />;
    case 'table':
      return <TablePreview path={path} text={text} complete={complete} />;
    case 'tree':
      return <TreePreview path={path} text={text} source={code} />;
    case 'notebook':
      return <NotebookPreview path={path} text={text} source={code} />;
    case 'log':
      return <LogPreview path={path} text={text} wrap={wrap} />;
    default:
      return code;
  }
}

function Picture({ path, url }: { path: string; url: string }) {
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
  if (state === 'failed') return <Quiet>The picture could not be shown.</Quiet>;
  return (
    <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/50 p-4">
      {state === 'loading' && <Skeleton className="absolute inset-4 size-auto" />}
      <img
        src={url}
        alt={path}
        className="relative max-h-full max-w-full object-contain"
        onLoad={() => {
          setState('shown');
        }}
        onError={() => {
          setState('failed');
        }}
      />
    </div>
  );
}

/** The browser has a viewer for it. The type is set here, whatever the file claims to be. */
function Pages({ path, url }: { path: string; url: string }) {
  const file = useBlob(url);
  const { data } = file;
  const show = useCallback(
    (frame: HTMLIFrameElement | null) => {
      if (!frame || !data) return;
      const address = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
      frame.src = address;
      return () => {
        URL.revokeObjectURL(address);
      };
    },
    [data],
  );
  if (file.isError) return <Failed title="The document could not be loaded" query={file} />;
  if (!data) {
    return (
      <div role="status" className="flex min-h-0 flex-1 p-4">
        <span className="sr-only">Loading the document</span>
        <Skeleton className="size-full" />
      </div>
    );
  }
  return <iframe ref={show} title={path} className="min-h-0 w-full flex-1 bg-muted" />;
}
