import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../testing/index.ts';
import { Button } from './button.tsx';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from './dialog.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './dropdown-menu.tsx';
import { PickerList } from './picker-list.tsx';
import { Popover, PopoverContent, PopoverTrigger, Tooltip } from './popover.tsx';
import { toast, Toaster } from './toast.tsx';

describe('Dialog', () => {
  it('opens with Enter, traps focus, closes with Escape and returns focus', async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger asChild>
          <Button>Rename</Button>
        </DialogTrigger>
        <DialogContent>
          <DialogTitle>Rename session</DialogTitle>
          <DialogDescription>Everyone sees this name.</DialogDescription>
          <Button>Save</Button>
        </DialogContent>
      </Dialog>,
    );
    const trigger = screen.getByRole('button', { name: 'Rename' });
    await user.tab();
    await user.keyboard('{Enter}');
    const dialog = screen.getByRole('dialog', { name: 'Rename session' });
    expect(dialog).toHaveAccessibleDescription('Everyone sees this name.');
    expect(await axeViolations(dialog)).toEqual([]);

    const save = screen.getByRole('button', { name: 'Save' });
    const close = screen.getByRole('button', { name: 'Close' });
    expect(save).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab();
    expect(save).toHaveFocus();
    await user.tab({ shift: true });
    expect(close).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toHaveFocus();
  });
});

describe('AlertDialog', () => {
  it('starts on cancel and acts only on confirm', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(
      <AlertDialog>
        <AlertDialogTrigger>Delete</AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>Delete it?</AlertDialogTitle>
          <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
          <AlertDialogCancel>Keep</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Delete it</AlertDialogAction>
        </AlertDialogContent>
      </AlertDialog>,
    );
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete it?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onConfirm).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete it' }));
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

it('Sheet opens as a named dialog and closes with its button', async () => {
  const user = userEvent.setup();
  render(
    <Sheet>
      <SheetTrigger>Details</SheetTrigger>
      <SheetContent side="left">
        <SheetTitle>Session details</SheetTitle>
        <SheetDescription>Settings.</SheetDescription>
      </SheetContent>
    </Sheet>,
  );
  await user.click(screen.getByRole('button', { name: 'Details' }));
  expect(screen.getByRole('dialog', { name: 'Session details' })).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

describe('DropdownMenu', () => {
  it('opens and moves with the arrow keys, skips disabled items and returns focus', async () => {
    const user = userEvent.setup();
    const onDelete = vi.fn();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button>Actions</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Rename</DropdownMenuItem>
          <DropdownMenuItem disabled>Duplicate</DropdownMenuItem>
          <DropdownMenuItem destructive onSelect={onDelete}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await user.tab();
    await user.keyboard('{ArrowDown}');
    expect(await axeViolations(screen.getByRole('menu'))).toEqual([]);
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onDelete).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'Actions' })).toHaveFocus();
  });

  it('stays open when it is opened again before the focus of the last time is given back', async () => {
    const onCloseAutoFocus = vi.fn();
    render(
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
        <DropdownMenuContent onCloseAutoFocus={onCloseAutoFocus}>
          <DropdownMenuItem>Rename</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const trigger = screen.getByRole('button', { name: 'Actions' });
    fireEvent.pointerDown(trigger, { button: 0 });
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    // Without a pause: what gives the focus back waits for a timer.
    fireEvent.pointerDown(trigger, { button: 0 });
    const menu = screen.getByRole('menu');
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(menu).toBeInTheDocument();
    expect(menu).toContainElement(document.activeElement as HTMLElement);
    expect(onCloseAutoFocus).not.toHaveBeenCalled();

    fireEvent.keyDown(menu, { key: 'Escape' });
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
    expect(onCloseAutoFocus).toHaveBeenCalledOnce();
  });
});

it('Popover opens with Enter and closes with Escape', async () => {
  const user = userEvent.setup();
  render(
    <Popover>
      <PopoverTrigger>Expiry</PopoverTrigger>
      <PopoverContent aria-label="Expiry details">Stops after 30 minutes.</PopoverContent>
    </Popover>,
  );
  await user.tab();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('dialog', { name: 'Expiry details' })).toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('button', { name: 'Expiry' })).toHaveFocus();
});

it('Tooltip describes its element on keyboard focus', async () => {
  const user = userEvent.setup();
  render(
    <Tooltip content="Copies the link">
      <Button>Share</Button>
    </Tooltip>,
  );
  await user.tab();
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Copies the link');
  expect(screen.getByRole('button', { name: 'Share' })).toHaveAccessibleDescription('Copies the link');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('Tooltip stays away when there is nothing more to say', async () => {
  const user = userEvent.setup();
  render(
    <Tooltip content="Share" isNeeded={() => false}>
      <Button>Share</Button>
    </Tooltip>,
  );
  await user.tab();
  expect(screen.getByRole('button', { name: 'Share' })).toHaveFocus();
  expect(screen.queryByRole('tooltip')).toBeNull();
});

describe('Toast', () => {
  it('shows a message with an action and can be dismissed', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Toaster />);
    act(() => {
      toast({
        title: 'Message not sent',
        description: 'You are offline.',
        variant: 'destructive',
        action: { label: 'Retry', hint: 'Send it again', onSelect },
      });
      toast({ title: 'Saved' });
    });
    expect(screen.getByText('You are offline.')).toBeInTheDocument();
    expect(await axeViolations(document.body)).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onSelect).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(screen.queryByText('Message not sent')).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => {
      expect(screen.queryByText('Saved')).toBeNull();
    });
  });

  it('keeps only the latest three', async () => {
    render(<Toaster />);
    act(() => {
      for (const title of ['One', 'Two', 'Three', 'Four']) toast({ title });
    });
    expect(await screen.findByText('Four')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Dismiss' })).toHaveLength(3);
  });
});

describe('PickerList', () => {
  const options = [
    { value: 'a', label: 'Local' },
    { value: 'b', label: 'Railway', problem: 'does not have Codex' },
    { value: 'c', label: 'Daytona', description: 'MicroVM' },
  ];

  it('chooses with the keyboard, passing over what cannot be chosen', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { container } = render(
      <PickerList label="Provider" options={options} value="a" onSelect={onSelect} />,
    );
    const list = screen.getByRole('listbox', { name: 'Provider' });
    expect(screen.queryByRole('combobox')).toBeNull();
    const [local, railway, daytona] = screen.getAllByRole('option');
    expect(local).toHaveAttribute('aria-selected', 'true');
    expect(railway).toHaveAccessibleName('Railway');
    expect(railway).toHaveAccessibleDescription('does not have Codex');
    expect(daytona).toHaveAccessibleName('Daytona');
    expect(daytona).toHaveAccessibleDescription('MicroVM');
    expect(local).not.toHaveAttribute('aria-describedby');
    expect(railway).toHaveAttribute('aria-disabled', 'true');
    expect(await axeViolations(container)).toEqual([]);

    await user.tab();
    expect(list).toHaveAttribute('aria-activedescendant', local?.id);
    await user.keyboard('{ArrowDown}');
    expect(list).toHaveAttribute('aria-activedescendant', daytona?.id);
    await user.keyboard('{Enter}');
    expect(onSelect.mock.calls).toEqual([['c']]);
    await user.keyboard('{ArrowDown}{Home}{End}{ArrowUp} ');
    expect(onSelect).toHaveBeenLastCalledWith('a');
    if (railway) await user.click(railway);
    expect(onSelect).toHaveBeenCalledTimes(2);
  });

  it('can be searched when it is long', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { container } = render(
      <PickerList label="Provider" options={options} value={null} onSelect={onSelect} searchFrom={3} />,
    );
    const search = screen.getByRole('combobox', { name: 'Search: Provider' });
    await user.type(search, 'dayt');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(await axeViolations(container)).toEqual([]);
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith('c');
    await user.type(search, 'x');
    expect(screen.getByText('Nothing matches.')).toBeInTheDocument();
  });
});
