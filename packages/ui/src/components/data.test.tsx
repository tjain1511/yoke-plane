import { MachineStatus, TurnStatus } from '@yoke/contracts';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../testing/index.ts';
import { CollapsibleCard } from './collapsible.tsx';
import { CodeBlock, CopyButton, JsonView } from './code.tsx';
import { Countdown, formatRemaining } from './countdown.tsx';
import { Alert, EmptyState, ErrorState, Progress } from './feedback.tsx';
import { Avatar } from './layout.tsx';
import {
  Breadcrumb,
  BreadcrumbItem,
  Pagination,
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHeader,
  TableRow,
  TableSortHead,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from './navigation.tsx';
import { formatRelative, RelativeTime } from './relative-time.tsx';
import { StatusBadge, StatusDot } from './status.tsx';

afterEach(() => {
  vi.useRealTimers();
});

it('Tabs move with the arrow keys and skip disabled tabs', async () => {
  const user = userEvent.setup();
  const { container } = render(
    <Tabs defaultValue="chat">
      <TabsList aria-label="Views">
        <TabsTrigger value="chat">Chat</TabsTrigger>
        <TabsTrigger value="files" disabled>
          Files
        </TabsTrigger>
        <TabsTrigger value="audit">Audit</TabsTrigger>
      </TabsList>
      <TabsContent value="chat">The conversation</TabsContent>
      <TabsContent value="audit">The log</TabsContent>
    </Tabs>,
  );
  await user.tab();
  expect(screen.getByRole('tab', { name: 'Chat' })).toHaveFocus();
  await user.keyboard('{ArrowRight}');
  expect(screen.getByRole('tab', { name: 'Audit' })).toHaveFocus();
  expect(screen.getByRole('tabpanel', { name: 'Audit' })).toHaveTextContent('The log');
  await user.keyboard('{Home}');
  expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  expect(await axeViolations(container)).toEqual([]);
});

it('Breadcrumb marks the current page', () => {
  render(
    <Breadcrumb>
      <BreadcrumbItem>
        <a href="/acme">Acme</a>
      </BreadcrumbItem>
      <BreadcrumbItem current>Sessions</BreadcrumbItem>
    </Breadcrumb>,
  );
  const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
  expect(within(nav).getByRole('link', { name: 'Acme' })).toBeInTheDocument();
  expect(within(nav).getByText('Sessions')).toHaveAttribute('aria-current', 'page');
});

describe('Table', () => {
  it('exposes the sort direction and asks for the next one', async () => {
    const user = userEvent.setup();
    const onSort = vi.fn();
    render(
      <Table label="Sessions">
        <TableHeader>
          <TableRow>
            <TableSortHead direction="ascending" onSort={onSort}>
              Name
            </TableSortHead>
            <TableSortHead direction={null} onSort={onSort}>
              Owner
            </TableSortHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableEmpty colSpan={2}>Nothing here</TableEmpty>
        </TableBody>
      </Table>,
    );
    expect(screen.getByRole('table', { name: 'Sessions' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveAttribute('aria-sort', 'ascending');
    expect(screen.getByRole('columnheader', { name: 'Owner' })).toHaveAttribute('aria-sort', 'none');
    await user.click(screen.getByRole('button', { name: 'Name' }));
    expect(onSort).toHaveBeenLastCalledWith('descending');
    await user.click(screen.getByRole('button', { name: 'Owner' }));
    expect(onSort).toHaveBeenLastCalledWith('ascending');
    expect(screen.getByRole('cell', { name: 'Nothing here' })).toHaveAttribute('colspan', '2');
  });

  it('keeps the name of the column with a cell, for where there is no room for columns', () => {
    render(
      <Table label="Members">
        <TableBody>
          <TableRow>
            <TableCell>Ada</TableCell>
            <TableCell label="Role">
              Admin <b>and owner</b>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(screen.getByRole('cell', { name: 'Ada' })).not.toHaveAttribute('data-label');
    const role = screen.getByRole('cell', { name: 'Admin and owner' });
    expect(role).toHaveAttribute('data-label', 'Role');
    // One box, so that the parts stay together at the end of the line.
    expect(role.childElementCount).toBe(1);
  });
});

it('Pagination disables the direction without a page', async () => {
  const user = userEvent.setup();
  const onNext = vi.fn();
  render(<Pagination onNext={onNext} />);
  expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(onNext).toHaveBeenCalledOnce();
});

describe('Feedback', () => {
  it('interrupts only for warnings and errors', () => {
    render(
      <>
        <Alert title="Saved" variant="success" />
        <Alert title="Failed" variant="destructive" />
      </>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    expect(screen.getByRole('alert')).toHaveTextContent('Failed');
  });

  it('offers a retry on errors, and not twice at once', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = render(<ErrorState message="Could not load." onRetry={onRetry} />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    rerender(<ErrorState message="Could not load." onRetry={onRetry} retrying />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('renders an empty state with a heading', () => {
    render(<EmptyState title="No sessions" headingAs="h2" />);
    expect(screen.getByRole('heading', { level: 2, name: 'No sessions' })).toBeInTheDocument();
  });

  it('reports progress, clamped, or none when unknown', () => {
    const { rerender } = render(<Progress label="Restoring" value={140} />);
    expect(screen.getByRole('progressbar', { name: 'Restoring' })).toHaveAttribute('aria-valuenow', '100');
    rerender(<Progress label="Restoring" value={null} />);
    expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
  });
});

it('Avatar falls back to initials', () => {
  render(<Avatar name="Ada King Lovelace" />);
  expect(screen.getByRole('img', { name: 'Ada King Lovelace' })).toHaveTextContent('AL');
});

describe('Status', () => {
  it('writes a distinct label for every status', () => {
    const texts = (elements: React.ReactElement[]) =>
      elements.map((element) => {
        const { container, unmount } = render(element);
        const text = container.textContent;
        unmount();
        return text;
      });
    const machine = texts(
      MachineStatus.options.map((status) => <StatusBadge key={status} kind="machine" status={status} />),
    );
    const turn = texts(
      TurnStatus.options.map((status) => <StatusDot key={status} kind="turn" status={status} />),
    );
    for (const labels of [machine, turn]) {
      expect(labels.every(Boolean)).toBe(true);
      expect(new Set(labels).size).toBe(labels.length);
    }
  });
});

describe('Countdown', () => {
  it.each([
    [0, '00:00'],
    [1, '00:01'],
    [61_000, '01:01'],
    [3_600_000, '1:00:00'],
    [47 * 3_600_000, '47:00:00'],
    [6 * 86_400_000 + 23.5 * 3_600_000, '6d 23h'],
    [-5, '00:00'],
  ])('formats %d ms as %s', (ms, text) => {
    expect(formatRemaining(ms)).toBe(text);
  });

  it('ticks each second, warns, announces only at thresholds and expires once', () => {
    vi.useFakeTimers({ now: 0 });
    const onExpire = vi.fn();
    const { container } = render(
      <Countdown label="Expires in" deadline={125_000} warnBelowMs={120_000} onExpire={onExpire} />,
    );
    const live = container.querySelector('[aria-live]');
    const wait = (ms: number) => {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    };
    expect(screen.getByRole('timer', { name: 'Expires in' })).toHaveTextContent('02:05');
    expect(live).toHaveTextContent('');
    wait(1000);
    expect(screen.getByRole('timer')).toHaveTextContent('02:04');
    expect(container.firstChild).toHaveAttribute('data-warning', 'false');
    wait(4000);
    expect(container.firstChild).toHaveAttribute('data-warning', 'true');
    expect(live).toHaveTextContent('Expires in less than 2 minutes');
    wait(30_000);
    expect(live).toHaveTextContent('Expires in less than 2 minutes');
    wait(30_000);
    expect(live).toHaveTextContent('Expires in less than 1 minute');
    expect(onExpire).not.toHaveBeenCalled();
    wait(60_000);
    wait(5000);
    expect(screen.queryByRole('timer')).toBeNull();
    expect(live).toHaveTextContent('Expired');
    expect(onExpire).toHaveBeenCalledOnce();
  });

  it('starts again when activity moves the deadline', () => {
    vi.useFakeTimers({ now: 10_000 });
    const { rerender } = render(<Countdown label="Expires in" deadline={5000} />);
    expect(screen.queryByRole('timer')).toBeNull();
    rerender(<Countdown label="Expires in" deadline="1970-01-01T00:01:10.000Z" />);
    expect(screen.getByRole('timer')).toHaveTextContent('01:00');
  });
});

describe('RelativeTime', () => {
  const now = Date.parse('2026-12-29T12:00:00Z');
  it.each([
    [-5_000, 'just now'],
    [-90_000, '1 minute ago'],
    [-3 * 3_600_000, '3 hours ago'],
    [-26 * 3_600_000, 'yesterday'],
    [5 * 60_000, 'in 5 minutes'],
  ])('describes an offset of %d ms as %s', (offset, text) => {
    expect(formatRelative(now + offset, now)).toBe(text);
  });

  it('keeps the exact time and moves on by itself', () => {
    vi.useFakeTimers({ now });
    render(<RelativeTime value="2026-12-29T11:58:30Z" />);
    const time = screen.getByText('1 minute ago');
    expect(time).toHaveAttribute('datetime', '2026-12-29T11:58:30Z');
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(time).toHaveTextContent('2 minutes ago');
  });
});

it('CollapsibleCard shows its details on request', async () => {
  const user = userEvent.setup();
  const { container } = render(
    <CollapsibleCard summary="github create_issue">The arguments</CollapsibleCard>,
  );
  const trigger = screen.getByRole('button', { name: 'github create_issue' });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('The arguments')).toBeNull();
  trigger.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByText('The arguments')).toBeInTheDocument();
  expect(await axeViolations(container)).toEqual([]);
});

describe('CopyButton', () => {
  it('copies and says so', async () => {
    const user = userEvent.setup();
    render(<CopyButton value="abc" label="Copy ID" />);
    await user.click(screen.getByRole('button', { name: 'Copy ID' }));
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe('abc');
  });

  it('says when the browser refuses', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    render(<CopyButton value="abc" />);
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText('Copying failed')).toBeInTheDocument();
  });
});

describe('Code', () => {
  it('CodeBlock can be reached and scrolled with the keyboard', async () => {
    const user = userEvent.setup();
    render(<CodeBlock title="login.ts" code="const a = 1;" />);
    await user.tab();
    await user.tab();
    expect(screen.getByRole('group', { name: 'login.ts' })).toHaveFocus();
  });

  it('JsonView opens and closes branches', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <JsonView value={{ limit: 20, filter: { state: 'open' }, none: null, list: [] }} />,
    );
    expect(container).toHaveTextContent('limit: 20');
    expect(container).toHaveTextContent('none: null');
    expect(screen.queryByText('"open"')).toBeNull();
    const branch = screen.getByRole('button', { name: /filter/ });
    expect(branch).toHaveAttribute('aria-expanded', 'false');
    branch.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('"open"')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('JsonView shows hostile text as text and limits long lists', () => {
    const { container } = render(
      <JsonView value={['<img src=x onerror=alert(1)>', ...Array.from({ length: 150 }, () => 1)]} />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container).toHaveTextContent('51 more');
  });
});
