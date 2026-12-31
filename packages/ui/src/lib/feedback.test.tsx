import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button } from '../components/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  Sheet,
  SheetContent,
  SheetTitle,
} from '../components/dialog.tsx';
import { LiveValue, ProgressLine } from '../components/live.tsx';
import { Segments } from '../components/navigation.tsx';
import { ScrollEdge } from '../components/scroll-edge.tsx';
import { setWindowWidth } from '../testing/index.ts';
import { useChange } from './use-change.ts';
import { useGlide } from './use-glide.ts';
import { useOutcome } from './use-outcome.ts';

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, 'getAnimations');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a sheet under a finger', () => {
  const HEIGHT = 400;
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(HEIGHT);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(HEIGHT);
  });

  /** From the middle, by `x` and `y`, in `ms`. */
  const pull = (from: Element, { x = 0, y = 0, ms = 1000 }: { x?: number; y?: number; ms?: number }) => {
    const touch = (type: string, part: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, {
        touches: type === 'touchend' ? [] : [{ clientX: 200 + x * part, clientY: 200 + y * part }],
      });
      Object.defineProperty(event, 'timeStamp', { value: part * ms });
      act(() => {
        from.dispatchEvent(event);
      });
      return event;
    };
    touch('touchstart', 0);
    const moves = [0.5, 1].map((part) => touch('touchmove', part));
    return { moves, letGo: () => touch('touchend', 1) };
  };

  function Example({ refuse = false }: { refuse?: boolean }) {
    const [open, setOpen] = useState(true);
    return (
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!refuse) setOpen(next);
        }}
      >
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Rename it</DialogTitle>
          <input aria-label="Title" />
        </DialogContent>
      </Dialog>
    );
  }

  it('follows it, and closes when it was pulled far enough', () => {
    setWindowWidth(390);
    render(<Example />);
    const sheet = screen.getByRole('dialog');
    const { moves, letGo } = pull(screen.getByRole('heading'), { y: 200 });
    expect(sheet.style.transform).toMatch(/^translateY\(1\d\dpx\)$/);
    // Nothing scrolls meanwhile.
    expect(moves.at(-1)?.defaultPrevented).toBe(true);
    letGo();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes on a short, quick one, and goes back after a short, slow one', () => {
    setWindowWidth(390);
    render(<Example />);
    const sheet = screen.getByRole('dialog');
    pull(screen.getByRole('heading'), { y: 60 }).letGo();
    expect(screen.getByRole('dialog')).toBe(sheet);
    expect(sheet.style.transform).toBe('');
    expect(sheet.dataset['drag']).toBe('settle');
    pull(screen.getByRole('heading'), { y: 60, ms: 60 }).letGo();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('goes back when the page does not let it close', async () => {
    setWindowWidth(390);
    render(<Example refuse />);
    pull(screen.getByRole('heading'), { y: 300 }).letGo();
    await vi.waitFor(() => {
      expect(screen.getByRole('dialog').style.transform).toBe('');
    });
  });

  it('stays where it is for a finger in a field, one that scrolls, and on a wide screen', () => {
    setWindowWidth(390);
    render(<Example />);
    const sheet = screen.getByRole('dialog');
    pull(screen.getByRole('textbox'), { y: 200 }).letGo();
    pull(screen.getByRole('heading'), { y: -200 }).letGo();
    pull(screen.getByRole('heading'), { x: 200, y: 50 }).letGo();
    sheet.scrollTop = 50;
    pull(screen.getByRole('heading'), { y: 200 }).letGo();
    sheet.scrollTop = 0;
    setWindowWidth(1280);
    pull(screen.getByRole('heading'), { y: 200 }).letGo();
    expect(screen.getByRole('dialog')).toBe(sheet);
    expect(sheet.style.transform).toBe('');
  });

  it('leaves to the side that it came from', () => {
    const onOpenChange = vi.fn();
    render(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent side="left" aria-describedby={undefined}>
          <SheetTitle>Navigation</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    pull(screen.getByRole('heading'), { x: 250 }).letGo();
    expect(onOpenChange).not.toHaveBeenCalled();
    pull(screen.getByRole('heading'), { x: -250 }).letGo();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it.each([
    { width: 390, stays: { x: 250 }, leaves: { y: 250 } },
    { width: 800, stays: { y: 250 }, leaves: { x: 250 } },
  ])('that fills a phone leaves downwards there only ($width)', ({ width, stays, leaves }) => {
    setWindowWidth(width);
    const onOpenChange = vi.fn();
    render(
      <Sheet open onOpenChange={onOpenChange}>
        <SheetContent fromBelowOnPhone aria-describedby={undefined}>
          <SheetTitle>Session panel</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    pull(screen.getByRole('heading'), stays).letGo();
    expect(onOpenChange).not.toHaveBeenCalled();
    pull(screen.getByRole('heading'), leaves).letGo();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('a list whose rows glide', () => {
  const Stub = globalThis.ResizeObserver;
  afterEach(() => {
    vi.stubGlobal('ResizeObserver', Stub);
  });

  function List({ rows }: { rows: string[] }) {
    return (
      <ul ref={useGlide()}>
        {rows.map((row) => (
          <li key={row}>{row}</li>
        ))}
      </ul>
    );
  }

  beforeEach(() => {
    // Says the size once when it starts, as in a browser.
    vi.stubGlobal('ResizeObserver', function (onResize: () => void) {
      return { observe: onResize, disconnect: vi.fn() };
    });
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'LI' ? [...(this.parentElement?.children ?? [])].indexOf(this) * 40 : 0;
    });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 600));
  });

  it('shows the way of the others and a picture of the one that left', async () => {
    Element.prototype.getAnimations = () => [];
    const { rerender } = render(<List rows={['One', 'Two', 'Three']} />);
    rerender(<List rows={['One', 'Three']} />);
    await act(async () => {
      await Promise.resolve();
    });
    const three = screen.getByText('Three');
    expect(three.style.getPropertyValue('--from-y')).toBe('40px');
    expect(three.dataset['glide']).toBe('a');
    expect(screen.getByText('One').dataset['glide']).toBeUndefined();
    const picture = document.querySelector('body > [data-leaving]');
    expect(picture).toHaveTextContent('Two');
    expect(picture).toHaveAttribute('inert');
    if (picture) fireEvent.animationEnd(picture);
    expect(document.querySelector('[data-leaving]')).toBeNull();
    fireEvent.animationEnd(three);
    expect(three.dataset['glide']).toBeUndefined();
  });

  it('shows no pictures when it is another list', async () => {
    Element.prototype.getAnimations = () => [];
    const { rerender } = render(<List rows={['1', '2', '3', '4', '5']} />);
    rerender(<List rows={['6']} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.querySelector('[data-leaving]')).toBeNull();
  });
});

describe('what has just changed', () => {
  function Changing({ value }: { value: string }) {
    return (
      <p className="highlight" {...useChange(value)}>
        {value}
      </p>
    );
  }

  it('gets a trace of colour each time, but not when it appears', () => {
    const { rerender } = render(<Changing value="Working" />);
    const mark = () => document.querySelector('p')?.dataset['changed'];
    expect(mark()).toBeUndefined();
    rerender(<Changing value="Ready" />);
    expect(mark()).toBe('a');
    rerender(<Changing value="Ready" />);
    expect(mark()).toBe('a');
    rerender(<Changing value="Working" />);
    expect(mark()).toBe('b');
  });

  it('is a number that takes the place of another one', () => {
    const { container, rerender } = render(<LiveValue>41%</LiveValue>);
    expect(container.querySelector('.animate-tick-in')).toBeNull();
    rerender(<LiveValue>42%</LiveValue>);
    expect(container.querySelector('.animate-tick-in')).toHaveTextContent('42%');
    expect(container).toHaveTextContent(/^42%$/);
  });
});

describe('a button', () => {
  function Save({ status }: { status: 'idle' | 'pending' | 'success' | 'error' }) {
    return (
      <Button loading={status === 'pending'} outcome={useOutcome({ status })}>
        Save
      </Button>
    );
  }

  it('says for a moment how it went', () => {
    vi.useFakeTimers();
    const { rerender } = render(<Save status="idle" />);
    rerender(<Save status="pending" />);
    expect(screen.getByRole('button')).not.toHaveTextContent('Done');
    rerender(<Save status="success" />);
    expect(screen.getByRole('status')).toHaveTextContent('Done');
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(screen.queryByRole('status')).toBeNull();
    rerender(<Save status="pending" />);
    rerender(<Save status="error" />);
    expect(screen.getByRole('status')).toHaveTextContent('Failed');
  });
});

it('shows the line of what is on its way only when that takes long', () => {
  vi.useFakeTimers();
  const line = () => document.querySelector('[data-progress-line]');
  const { rerender } = render(<ProgressLine active />);
  act(() => {
    vi.advanceTimersByTime(200);
  });
  rerender(<ProgressLine active={false} />);
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(line()).toBeNull();
  rerender(<ProgressLine active />);
  act(() => {
    vi.advanceTimersByTime(400);
  });
  expect(line()).not.toBeNull();
  rerender(<ProgressLine active={false} />);
  expect(line()).toBeNull();
});

it('gives a bar its shadow once something has scrolled under it', () => {
  render(
    <div data-testid="scroller">
      <ScrollEdge />
    </div>,
  );
  const scroller = screen.getByTestId('scroller');
  const edge = scroller.firstElementChild;
  expect(edge).not.toHaveAttribute('data-over');
  scroller.scrollTop = 30;
  fireEvent.scroll(scroller);
  expect(edge).toHaveAttribute('data-over');
});

it('chooses one of a few segments', async () => {
  const onChange = vi.fn();
  render(
    <Segments
      label="Status"
      value="open"
      options={[
        ['open', 'Open'],
        ['archived', 'Archived'],
      ]}
      onChange={onChange}
    />,
  );
  expect(screen.getByRole('button', { name: 'Open', pressed: true })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Archived' }));
  expect(onChange).toHaveBeenCalledWith('archived');
});
