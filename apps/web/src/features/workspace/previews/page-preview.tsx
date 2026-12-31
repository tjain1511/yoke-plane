import {
  frameName,
  PREVIEW_SANDBOX,
  PreviewRequest,
  previewPolicy,
  preparePage,
  themeMessage,
} from '@yoke/contracts';
import { Skeleton, toast, useTheme } from '@yoke/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePreview } from '../../../api/workspace-queries.ts';
import { Failed, Quiet } from '../parts.tsx';
import { useWorkspaceContext } from '../workspace-context.ts';
import type { PreviewedFile } from './preview-types.ts';

const Waiting = () => (
  <div role="status" className="absolute inset-0 flex p-4">
    <span className="sr-only">Loading the page</span>
    <Skeleton className="size-full" />
  </div>
);

/**
 * HTML that an agent wrote (ADR 0048). It never gets the origin of the product: a server sends it from
 * another name, or it stands in the frame itself, and the sandbox takes its origin away either way.
 */
export function PagePreview({ file }: { file: PreviewedFile }) {
  const { org, session, outputs } = useWorkspaceContext();
  const { hasAddress, network } = outputs.previews;
  const { target, version, text, complete, path } = file;
  const preview = usePreview(org, session.id, hasAddress ? { target, version } : null);
  const url = preview.data?.url ?? null;
  const isHere = !hasAddress || preview.data?.url === null;
  const html = useMemo(
    () =>
      isHere && text !== null && complete
        ? preparePage(text, { policy: previewPolicy({ network, folder: null }) })
        : null,
    [isHere, text, complete, network],
  );
  if (preview.isError) return <Failed title="The preview could not be opened" query={preview} />;
  if (isHere && html === null) {
    return <Quiet>Only the beginning of this page is here. Read all of it to see the preview.</Quiet>;
  }
  if (html === null && url === null) {
    return (
      <div className="relative min-h-0 flex-1">
        <Waiting />
      </div>
    );
  }
  return (
    <>
      {html !== null && (
        <p className="shrink-0 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
          Files next to the page are not loaded here.
        </p>
      )}
      <Frame title={path} source={url === null ? { srcDoc: html ?? '' } : { src: url }} />
    </>
  );
}

/** A page that sends a form while it loads never says that it has loaded. */
const LOADED_AT_THE_LATEST_MS = 5000;

function Frame({ title, source }: { title: string; source: { src: string } | { srcDoc: string } }) {
  const { resolvedTheme } = useTheme();
  const frame = useRef<HTMLIFrameElement>(null);
  const [isLoaded, setLoaded] = useState(false);
  // Later changes go in as a message, because a new name would not reach a page that is there.
  const [name] = useState(() => frameName(resolvedTheme));
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(themeMessage(resolvedTheme), '*');
  }, [resolvedTheme, isLoaded]);
  useEffect(() => {
    const timer = setTimeout(() => {
      setLoaded(true);
    }, LOADED_AT_THE_LATEST_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  useEffect(() => {
    const listen = ({ source: from, data }: MessageEvent<unknown>) => {
      if (from === null || from !== frame.current?.contentWindow) return;
      const asked = PreviewRequest.safeParse(data);
      // The page says that somebody clicked. The browser knows.
      if (!asked.success || !navigator.userActivation.isActive) return;
      navigator.clipboard.writeText(asked.data.text).then(
        () => toast({ title: 'The page copied text', variant: 'success' }),
        () => toast({ title: 'The text could not be copied', variant: 'destructive' }),
      );
    };
    window.addEventListener('message', listen);
    return () => {
      window.removeEventListener('message', listen);
    };
  }, []);
  return (
    <div className="relative flex min-h-0 flex-1 bg-white dark:bg-background">
      {!isLoaded && <Waiting />}
      <iframe
        ref={frame}
        title={`Preview of ${title}`}
        name={name}
        sandbox={PREVIEW_SANDBOX}
        referrerPolicy="no-referrer"
        {...source}
        className="relative min-h-0 w-full flex-1"
        onLoad={() => {
          setLoaded(true);
        }}
      />
    </div>
  );
}
