import type { ProviderProfileView } from '@yoke/contracts';
import { Fragment, type ReactNode } from 'react';
import { outlineText } from './providers.ts';

/**
 * What to tell somebody who chooses a provider, for the description of an option: the note of whoever set
 * it up, then how large its machines are, then `more`. Undefined when there is nothing to tell.
 */
export function providerAbout(
  { note, machine }: Pick<ProviderProfileView, 'note' | 'machine'>,
  more = '',
): ReactNode {
  const lines = [note, outlineText(machine), more].filter(Boolean);
  if (lines.length === 0) return undefined;
  return (
    <span className="grid gap-0.5 wrap-anywhere">
      {lines.map((line, index) => (
        // The space keeps the lines apart where they are read out as one text.
        <Fragment key={index}>
          {index > 0 && ' '}
          <span>{line}</span>
        </Fragment>
      ))}
    </span>
  );
}
