import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { Dialog, DialogContent, DialogTitle } from '../components/dialog.tsx';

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

const closeAfterTyping = async () => {
  const user = userEvent.setup();
  render(<Editor />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Ada');
  await user.keyboard('{Escape}');
};

describe('a dialog that leaves the page while it is open', () => {
  it('gives the focus back to what opened it', async () => {
    await closeAfterTyping();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit' })).toHaveFocus();
  });

  it('leaves the focus where the person went while the dialog was closing', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Leaving open={false} />);
    await user.click(screen.getByRole('button', { name: 'Opener' }));
    rerender(<Leaving open />);
    await screen.findByRole('dialog');
    rerender(<Leaving open={false} />);
    // Radix gives the focus back in a task of its own, after this.
    screen.getByRole('button', { name: 'Next', hidden: true }).focus();
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus();
  });
});

function Leaving({ open }: { open: boolean }) {
  return (
    <>
      <button type="button">Opener</button>
      <button type="button">Next</button>
      <Dialog open={open}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Leaving</DialogTitle>
        </DialogContent>
      </Dialog>
    </>
  );
}
