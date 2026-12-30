import { Button, cn, IconButton, Spinner, Tooltip } from '@yoke/ui';
import { CircleAlert, ImagePlus, X } from 'lucide-react';
import { type ReactElement, useRef } from 'react';
import { focusComposer } from '../chat/focus.ts';
import type { DraftImage } from './image-drafts.ts';
import { type ComposerImages, IMAGE_TYPES } from './use-composer-images.ts';

/** Opens the file dialog. Where images cannot be sent it stays reachable, and says why. */
export function AttachButton({ images }: { images: ComposerImages }) {
  const picker = useRef<HTMLInputElement>(null);
  const { unavailable, add } = images;
  const button: ReactElement = (
    <IconButton
      label={unavailable === null ? 'Attach images' : `Attach images. ${unavailable}`}
      aria-disabled={unavailable !== null}
      className="size-8 text-muted-foreground"
      onClick={() => {
        if (unavailable === null) picker.current?.click();
      }}
    >
      <ImagePlus aria-hidden />
    </IconButton>
  );
  return (
    <>
      <Tooltip content={unavailable ?? 'Attach images. You can also paste or drop them.'}>{button}</Tooltip>
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        accept={IMAGE_TYPES.join(',')}
        aria-label="Images to attach"
        onChange={({ target }) => {
          add([...(target.files ?? [])]);
          // The same file can be chosen again after it was removed.
          target.value = '';
          focusComposer();
        }}
      />
    </>
  );
}

/** The images that go with the message, above its text, and what is wrong with them. */
export function ImageStrip({ images }: { images: ComposerImages }) {
  const { items, unavailable, notice, dropping, remove } = images;
  const stuck = unavailable === null ? null : images.problem;
  const failed = items.flatMap(({ name, error }) =>
    error === null ? [] : `${name} was not uploaded. ${error}`,
  );
  const problems = [...new Set([notice, stuck, ...failed].filter((problem) => problem !== null))];
  return (
    <>
      {items.length > 0 && (
        <ul aria-label="Attached images" className="flex flex-wrap gap-3 px-2 pt-2 pb-1 pointer-coarse:gap-4">
          {items.map((image) => (
            <Thumbnail
              key={image.key}
              image={image}
              onRemove={() => {
                remove(image.key);
                focusComposer();
              }}
            />
          ))}
        </ul>
      )}
      {problems.length > 0 && (
        <div role="alert" className="grid gap-1 px-2 text-xs text-destructive">
          {problems.map((problem) => (
            <p key={problem}>{problem}</p>
          ))}
        </div>
      )}
      {dropping && (
        <p className="pointer-events-none absolute inset-0 z-1 grid place-items-center rounded-2xl bg-background/90 text-sm font-medium">
          {unavailable ?? 'Drop the images to attach them'}
        </p>
      )}
    </>
  );
}

function Thumbnail({ image, onRemove }: { image: DraftImage; onRemove: () => void }) {
  const { name, src, attachment, error, retry } = image;
  const uploading = attachment === null && error === null;
  return (
    <li className="relative size-16 animate-pop-in pointer-coarse:size-18">
      <img
        src={src}
        alt={name}
        title={name}
        className={cn(
          'size-full rounded-lg border border-border bg-muted object-cover',
          attachment === null && 'opacity-40',
          error !== null && 'border-destructive',
        )}
      />
      {(uploading || error !== null) && (
        <span className="absolute inset-0 grid place-items-center">
          {uploading ? (
            <Spinner label={`Uploading ${name}`} />
          ) : retry ? (
            <Button
              size="sm"
              variant="outline"
              aria-label={`Retry ${name}`}
              className="h-6 px-1.5"
              onClick={retry}
            >
              Retry
            </Button>
          ) : (
            <CircleAlert aria-hidden className="size-5 text-destructive" />
          )}
        </span>
      )}
      <IconButton
        label={`Remove ${name}`}
        variant="outline"
        className="touch-target absolute -top-2 -right-2 size-6 rounded-full pointer-coarse:size-7 [&_svg]:size-3"
        onClick={onRemove}
      >
        <X aria-hidden />
      </IconButton>
    </li>
  );
}
