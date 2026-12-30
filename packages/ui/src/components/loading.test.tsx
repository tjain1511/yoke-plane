import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axeViolations } from '../testing/index.ts';
import { Button } from './button.tsx';
import { LoadingLine, LoadingRows } from './loading.tsx';
import { BusyMark, Spinner } from './spinner.tsx';

const ROOT = join(import.meta.dirname, '../../../..');

/** Another spinner than the shared ones: an icon that turns, or a pulse of its own. */
const AD_HOC =
  /\bLoader(?:2|Circle|Pinwheel)?\b(?=[^']*lucide)|<Loader(?:2|Circle|Pinwheel)?\b|(?<![\w-])animate-(?:spin|pulse|ping|bounce)\b/;
/** Where something blinks that is no wait: the caret of an answer that is being written. */
const ALLOWED = ['apps/web/src/features/chat/messages.tsx'];
/** Words that stand alone, without the picture that says that something goes on. */
const BARE = />\s*Loading[^<{]*…?\s*<\/(?:p|div|li|td)>/;

describe('waiting', () => {
  it('has a name and the picture of the step', async () => {
    const { container } = render(
      <LoadingLine glyph="cloning" detail={<span>40%</span>}>
        Cloning acme/shop
      </LoadingLine>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Cloning acme/shop40%');
    expect(container.querySelector('[data-state=cloning]')).not.toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('shows the shapes of a list, which a screen reader hears once', async () => {
    const { container } = render(<LoadingRows label="Loading the files" rows={5} icon />);
    expect(screen.getByRole('status')).toHaveTextContent(/^Loading the files$/);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('has one mark, in buttons too', () => {
    const mark = render(<BusyMark />).container.innerHTML;
    const { container } = render(<Button loading>Save</Button>);
    expect(container.innerHTML).toContain(mark);
    expect(render(<Spinner label="Uploading" />).getByText('Uploading')).toHaveClass('sr-only');
  });

  it.each(['packages/ui/src', 'apps/web/src'])('is never drawn in another way in %s', (folder) => {
    const files = readdirSync(join(ROOT, folder), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
      .map((file) => join(folder, file));
    expect(files.length).toBeGreaterThan(10);
    const bad = files.filter((file) => {
      const text = readFileSync(join(ROOT, file), 'utf8');
      return (AD_HOC.test(text) && !ALLOWED.includes(file)) || BARE.test(text);
    });
    expect(bad).toEqual([]);
  });
});
