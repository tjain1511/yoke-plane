import {
  Button,
  buttonVariants,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  IconButton,
} from '@yoke/ui';
import { Link } from '@tanstack/react-router';
import { Code, Expand, ExternalLink, Eye } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useServices } from '../../../services.tsx';
import { useWorkspaceContext } from '../workspace-context.ts';
import { canBeOpened, hasText, previewOf } from './kinds.ts';
import type { PreviewedFile } from './preview-types.ts';

interface PreviewActionsProps {
  file: PreviewedFile;
  source: boolean;
  onSourceChange: (source: boolean) => void;
  /** The same once more, for the whole screen. */
  children: ReactNode;
}

const small = cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-7');

/** Preview or source, the whole screen, and a tab of its own. */
export function PreviewActions({ file, source, onSourceChange, children }: PreviewActionsProps) {
  const [isFull, setFull] = useState(false);
  const preview = previewOf(file, file.text);
  if (preview === null || preview === 'none') return null;
  return (
    <>
      {hasText(file) && (
        <Button
          size="sm"
          variant="ghost"
          className="px-2"
          onClick={() => {
            onSourceChange(!source);
          }}
        >
          {source ? <Eye aria-hidden /> : <Code aria-hidden />}
          {source ? 'Preview' : 'Source'}
        </Button>
      )}
      <IconButton
        label="Full screen"
        data-full-screen
        className="size-7"
        onClick={() => {
          setFull(true);
        }}
      >
        <Expand aria-hidden />
      </IconButton>
      <NewTab file={file} />
      {isFull && (
        <Dialog open onOpenChange={setFull}>
          <DialogContent
            className={cn(
              'flex flex-col gap-0 overflow-hidden p-0 max-sm:top-0 max-sm:max-h-none max-sm:rounded-none max-sm:p-0',
              'sm:top-2 sm:left-2 sm:h-[calc(100dvh-1rem)] sm:max-h-none sm:w-[calc(100vw-1rem)] sm:max-w-none sm:translate-none sm:p-0',
            )}
          >
            <DialogTitle className="shrink-0 truncate border-b border-border py-3.5 pr-14 pl-4 text-sm">
              {file.path}
            </DialogTitle>
            <DialogDescription className="sr-only">The preview, as large as the screen.</DialogDescription>
            <div className="flex min-h-0 flex-1 flex-col">{children}</div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

/** Files that the browser shows by itself lead to themselves. For the others it is this page, wide. */
function NewTab({ file }: { file: PreviewedFile }) {
  const { org, session, outputs, place } = useWorkspaceContext();
  const { workspaceUrls } = useServices();
  const how = canBeOpened(previewOf(file, file.text));
  const address =
    how === 'preview' && outputs.previews.hasAddress
      ? workspaceUrls.preview(org, session.id, file.target)
      : how === 'itself'
        ? file.url
        : null;
  const shared = {
    ...{ target: '_blank', className: small, title: 'Open in a new tab' },
    'aria-label': 'Open in a new tab',
  };
  if (address !== null) {
    return (
      <a href={address} rel="noopener noreferrer" {...shared}>
        <ExternalLink aria-hidden />
      </a>
    );
  }
  return (
    <Link
      to="/o/$orgSlug/sessions/$sessionId"
      params={{ orgSlug: org, sessionId: session.id }}
      search={{ ...place, wide: true }}
      rel="noopener"
      {...shared}
    >
      <ExternalLink aria-hidden />
    </Link>
  );
}
