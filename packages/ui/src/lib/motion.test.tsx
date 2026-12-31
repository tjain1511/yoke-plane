import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ReactNode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Dialog, DialogContent, DialogTitle } from '../components/dialog.tsx';
import { SecretInput } from '../components/input.tsx';
import { useArrivals } from './use-arrivals.ts';

/** Like most dialogs: there or not, and opened without a DialogTrigger. */
function Editor() {
  const [editing, setEditing] = useState(false);
  const close = () => {
    setEditing(false);
  };
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setEditing(true);
        }}
      >
        Edit
      </button>
      {editing && (
        <Dialog open onOpenChange={close}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle id="title">Edit it</DialogTitle>
            <input aria-label="Name" />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

const pictures = () => [...document.querySelectorAll<HTMLElement>('body > [inert]')];
const closeAfterTyping = async () => {
  const user = userEvent.setup();
  render(<Editor />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Ada');
  await user.keyboard('{Escape}');
};

describe('a dialog that leaves the page while it is open', () => {
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'getAnimations');
    vi.useRealTimers();
  });

  it('leaves a picture for its exit animation, which nobody can use or read', async () => {
    // jsdom has no animations, so without this there is nothing to play.
    Element.prototype.getAnimations = () => [];
    await closeAfterTyping();
    const [overlay, panel] = pictures();
    expect(pictures()).toHaveLength(2);
    expect(overlay).toHaveAttribute('data-state', 'closed');
    expect(panel).toHaveAttribute('aria-hidden', 'true');
    expect(panel).not.toHaveAttribute('role');
    expect(panel?.querySelector('[id]')).toBeNull();
    expect(panel?.querySelector('input')).toHaveValue('Ada');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit' })).toHaveFocus();
    // An animation of something inside is not its own.
    if (panel?.firstElementChild) fireEvent.animationEnd(panel.firstElementChild);
    expect(pictures()).toHaveLength(2);
    for (const picture of pictures()) fireEvent.animationEnd(picture);
    expect(pictures()).toEqual([]);
  });

  it('starts nothing again that was in it', async () => {
    Element.prototype.getAnimations = () => [];
    const { unmount } = render(
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Preview</DialogTitle>
          <iframe title="A page" className="flex-1" srcDoc="<p>page</p>" />
          <video src="data:," />
        </DialogContent>
      </Dialog>,
    );
    unmount();
    await Promise.resolve();
    expect(pictures()).toHaveLength(2);
    expect(document.querySelector('iframe, video')).toBeNull();
    expect(pictures()[1]?.querySelector('.flex-1')).toBeEmptyDOMElement();
    for (const picture of pictures()) fireEvent.animationEnd(picture);
  });

  it('leaves no picture of a secret', async () => {
    Element.prototype.getAnimations = () => [];
    const Secret = ({ children }: { children: ReactNode }) => (
      <Dialog open>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Token</DialogTitle>
          {children}
        </DialogContent>
      </Dialog>
    );
    for (const secret of [
      <SecretInput key="field" aria-label="Key" defaultValue="synthetic-key" />,
      <p key="text" data-secret>
        synthetic-key
      </p>,
    ]) {
      const { unmount } = render(<Secret>{secret}</Secret>);
      screen.getByRole('dialog');
      unmount();
      await Promise.resolve();
      // The overlay has nothing to hide.
      expect(pictures()).toHaveLength(1);
      expect(document.body).not.toHaveTextContent('Token');
      expect(document.querySelector('[data-secret]')).toBeNull();
      for (const picture of pictures()) fireEvent.animationEnd(picture);
    }
  });
});

it('marks a list as live only after its first rows were painted', async () => {
  const List = ({ ready }: { ready: boolean }) => <ul {...useArrivals(ready)} />;
  const { rerender } = render(<List ready={false} />);
  const list = screen.getByRole('list');
  const nextFrame = () =>
    act(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => {
            resolve();
          }),
        ),
    );
  await nextFrame();
  expect(list).not.toHaveAttribute('data-live');
  rerender(<List ready />);
  expect(list).not.toHaveAttribute('data-live');
  await nextFrame();
  expect(list).toHaveAttribute('data-live');
});
