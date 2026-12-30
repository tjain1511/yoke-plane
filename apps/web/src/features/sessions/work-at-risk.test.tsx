import { MachineStatus, type MachineView } from '@yoke/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { machine } from '../../demo/demo-data.ts';
import { formatDateTime } from '../../lib/format.ts';
import { isWorkAtRisk, WORK_AT_RISK_WARNING_MS, WorkAtRisk } from './work-at-risk.tsx';

const lifetimeDeadlineAt = '2027-01-02T10:30:00.000Z';
const expiring = machine(Date.now(), { willLoseWork: true, lifetimeDeadlineAt });
const symbol = () => screen.getByRole('button', { name: 'Work at risk' });

describe('the warning about work at risk', () => {
  it('is a symbol with a name, and explains itself to the mouse', async () => {
    const user = userEvent.setup();
    const { container } = render(<WorkAtRisk machine={expiring} />);
    expect(container).toHaveTextContent(/^$/);
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.hover(symbol());
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent(
      `This machine will be destroyed at ${formatDateTime(lifetimeDeadlineAt)}`,
    );
    expect(tooltip).toHaveTextContent('Work that is not pushed or exported by then will be lost.');
    // A press of the mouse does not take it away.
    await user.click(symbol());
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
    expect(await axeViolations(container)).toEqual([]);
  });

  it('explains itself to the keyboard', async () => {
    const user = userEvent.setup();
    render(<WorkAtRisk machine={expiring} />);
    await user.tab();
    expect(symbol()).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toBeInTheDocument();
    expect(symbol()).toHaveAccessibleDescription(/will be destroyed at/);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('explains itself to a finger, until it touches something else', async () => {
    const user = userEvent.setup();
    render(
      <>
        <WorkAtRisk machine={{ ...expiring, lifetimeDeadlineAt: null }} />
        <p>Elsewhere</p>
      </>,
    );
    await user.pointer({ keys: '[TouchA]', target: symbol() });
    expect(await screen.findByRole('tooltip')).toHaveTextContent('This machine will be destroyed soon');
    fireEvent.pointerDown(screen.getByText('Elsewhere'));
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('is for machines that end within 48 hours and still have the work', () => {
    const now = Date.now();
    const ending = (hours: number, change: Partial<MachineView> = {}) =>
      machine(now, { lifetimeDeadlineAt: new Date(now + hours * 3_600_000).toISOString(), ...change });
    expect(WORK_AT_RISK_WARNING_MS).toBe(48 * 3_600_000);
    expect(isWorkAtRisk(null, now)).toBe(false);
    expect(isWorkAtRisk(ending(48), now)).toBe(true);
    expect(isWorkAtRisk(ending(48.01), now)).toBe(false);
    // Also one that would be paused before.
    expect(isWorkAtRisk(ending(1, { willLoseWork: false }), now)).toBe(true);
    expect(isWorkAtRisk(ending(72, { status: 'paused', willLoseWork: true }), now)).toBe(false);
    expect(isWorkAtRisk(ending(1, { lifetimeDeadlineAt: null }), now)).toBe(false);
    const warned = MachineStatus.options.filter((status) => isWorkAtRisk(ending(1, { status }), now));
    expect(warned).toEqual(['booting', 'running', 'pausing', 'paused', 'resuming']);
  });
});
