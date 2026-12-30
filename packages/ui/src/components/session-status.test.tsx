import { MachineStatus, SessionState } from '@yoke/contracts';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axeViolations } from '../testing/index.ts';
import { sessionStatus, SessionStatusBadge, SessionStatusGlyph } from './session-status.tsx';

const at = (state: SessionState | null, status: MachineStatus | null, reason: string | null = null) =>
  sessionStatus({ state, machine: status && { status }, reason });

describe('the one status of a session', () => {
  it.each([
    ['working', 'running', 'Working', 'busy', 'Machine running · agent is working'],
    ['idle', 'running', 'Running', 'awake', 'Machine running · agent is idle'],
    [
      'background',
      'running',
      'Background tasks',
      'tending',
      'Machine running · background tasks are running',
    ],
    ['awaiting_approval', 'running', 'Needs approval', 'asking', 'Waits for approval · machine running'],
    ['failed', 'running', 'Failed', 'broken', 'The last turn failed · machine running'],
    ['idle', 'requested', 'Starting', 'starting', 'Machine requested'],
    ['idle', 'booting', 'Starting', 'starting', 'Machine starting'],
    ['idle', 'resuming', 'Waking up', 'starting', 'Machine resuming'],
    ['idle', 'pausing', 'Pausing', 'stopping', 'Machine pausing'],
    ['idle', 'paused', 'Paused', 'asleep', 'Machine paused'],
    ['idle', 'destroying', 'Shutting down', 'stopping', 'Machine shutting down'],
    ['idle', 'destroyed', 'Shut down', 'off', 'Machine shut down'],
    ['idle', 'failed', 'Failed', 'broken', 'Machine failed'],
    ['idle', null, 'No machine', 'off', 'No machine'],
    ['queued', 'paused', 'Queued', 'waiting', 'A message is queued · machine paused'],
    ['queued', null, 'Queued', 'waiting', 'A message is queued · no machine'],
    // The machine that comes is why the message waits.
    ['queued', 'provisioning', 'Starting', 'starting', 'Machine provisioning · a message is queued'],
    ['queued', 'resuming', 'Waking up', 'starting', 'Machine resuming · a message is queued'],
    // Nobody works where nothing runs.
    ['working', 'destroying', 'Shutting down', 'stopping', 'Machine shutting down'],
    ['background', 'paused', 'Paused', 'asleep', 'Machine paused'],
    ['archived', 'destroyed', 'Shut down', 'off', 'Machine shut down · session is archived'],
    [null, 'running', 'Running', 'awake', 'Machine running'],
  ] as const)('%s on a machine that is %s: %s', (state, status, label, glyph, detail) => {
    expect(at(state, status)).toMatchObject({ label, glyph, detail });
  });

  it('puts an approval before a failure, and a failure before the rest', () => {
    for (const status of MachineStatus.options) {
      expect(at('awaiting_approval', status).label).toBe('Needs approval');
      expect(at('failed', status).label).toBe('Failed');
    }
    for (const state of SessionState.options) {
      expect(at(state, 'failed').label).toBe(state === 'awaiting_approval' ? 'Needs approval' : 'Failed');
    }
  });

  it('says why something failed', () => {
    expect(at('failed', 'paused', 'It broke').detail).toBe('The last turn failed: It broke · machine paused');
    expect(at('queued', 'failed', 'No room').detail).toBe('Machine failed: No room · a message is queued');
  });

  it('never says that an agent is idle, except in the tooltip', async () => {
    const all = SessionState.options.flatMap((state) =>
      [...MachineStatus.options, null].map((status) => at(state, status)),
    );
    const { container } = render(
      <>
        {all.map((status, index) => (
          <SessionStatusBadge key={index} status={status} />
        ))}
      </>,
    );
    expect(container).not.toHaveTextContent(/idle/i);
    expect(container.querySelectorAll('.glyph')).toHaveLength(all.length);
    expect(container.querySelector('span')).toHaveAttribute('title', all[0]?.detail);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('has a dot for an answer that nobody has seen', () => {
    const { container, rerender } = render(<SessionStatusGlyph status={at('idle', 'paused')} />);
    expect(container.querySelector('[data-unread]')).toBeNull();
    rerender(<SessionStatusGlyph unread status={at('idle', 'paused')} />);
    expect(container.querySelector('[data-unread]')).not.toBeNull();
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
  });
});
