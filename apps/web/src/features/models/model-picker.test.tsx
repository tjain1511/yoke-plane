import type { HarnessModelsView, ModelChoice } from '@yoke/contracts';
import { render, screen, waitFor, within } from '@testing-library/react';
import { axeViolations, setWindowWidth } from '@yoke/ui/testing';
import userEvent from '@testing-library/user-event';
import { Cpu } from 'lucide-react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { harnessModels } from '../../demo/demo-models.ts';
import { ChoiceButton } from './choice-button.tsx';
import { ModelPicker } from './model-picker.tsx';
import { splitModels } from './models.ts';

const viewOf = (harness: string, change: Partial<HarnessModelsView> = {}): HarnessModelsView => {
  const found = harnessModels().find((view) => view.harness === harness);
  if (!found) throw new Error(`no models of ${harness}`);
  return { ...found, ...change };
};
/** By touch: without a layout, a mouse on its way to the second menu closes it. */
const tap = (user: ReturnType<typeof userEvent.setup>, target: Element) =>
  user.pointer([{ keys: '[TouchA]', target }]);
const DEFAULT: ModelChoice = { model: null, reasoningEffort: null };

function open(view: HarnessModelsView, initial = DEFAULT) {
  const onChange = vi.fn();
  function Picker() {
    const [choice, setChoice] = useState(initial);
    return (
      <ModelPicker
        trigger={<ChoiceButton label="Model" value="Models" icon={Cpu} />}
        view={view}
        choice={choice}
        onChange={(next) => {
          onChange(next);
          setChoice(next);
        }}
      />
    );
  }
  render(<Picker />);
  const user = userEvent.setup();
  const trigger = screen.getByRole('button', { name: 'Model: Models' });
  return { user, onChange, trigger };
}
const effortRow = () => screen.findByRole('menuitem', { name: /^Effort/ });
const efforts = () => screen.findByRole('group', { name: 'Effort' });

describe.each([
  ['beside the menu', 1024],
  ['in its place', 375],
])('the effort opens %s', (_where, width) => {
  it('with the keyboard, and gives the focus back', async () => {
    setWindowWidth(width);
    const { user, onChange, trigger } = open(viewOf('codex'));
    trigger.focus();
    await user.keyboard('{Enter}');
    const row = await effortRow();
    expect(row).toHaveTextContent('EffortMedium');
    expect(row).toHaveAttribute('aria-haspopup', 'menu');
    expect(row.closest('[data-scrolls]')).toBeNull();
    for (const leave of ['{Escape}', '{ArrowLeft}']) {
      (await effortRow()).focus();
      await user.keyboard('{ArrowRight}');
      await efforts();
      await waitFor(() => {
        expect(document.activeElement?.closest('[role=menu]')).toContainElement(
          screen.getByRole('group', { name: 'Effort' }),
        );
      });
      expect(await axeViolations(document.body)).toEqual([]);
      await user.keyboard(leave);
      await waitFor(async () => {
        expect(await effortRow()).toHaveFocus();
      });
      expect(screen.queryByRole('group', { name: 'Effort' })).toBeNull();
    }
    await user.keyboard('{Enter}');
    const medium = within(await efforts()).getByRole('menuitemradio', { name: /^Medium/ });
    expect(medium).toBeChecked();
    expect(medium).toHaveTextContent('Default');
    medium.focus();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onChange.mock.calls).toEqual([[{ model: null, reasoningEffort: 'high' }]]);
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull();
    });
    expect(trigger).toHaveFocus();
  });

  it('and the other models are one step away, too', async () => {
    setWindowWidth(width);
    const { user, onChange, trigger } = open(viewOf('codex'), { model: 'gpt-5.5', reasoningEffort: 'high' });
    await user.click(trigger);
    const first = within(await screen.findByRole('group', { name: 'Model' }));
    // The default, the first four, and the chosen one.
    expect(first.getAllByRole('menuitemradio')).toHaveLength(6);
    expect(first.getByRole('menuitemradio', { name: /^GPT-5\.5/ })).toBeChecked();
    await user.click(screen.getByRole('menuitem', { name: 'More models' }));
    const more = within(await screen.findByRole('group', { name: 'More models' }));
    expect(more.getAllByRole('menuitemradio')).toHaveLength(7);
    expect(screen.getByRole('menuitem', { name: 'Another model…' })).toBeInTheDocument();
    await tap(user, more.getByRole('menuitemradio', { name: /^GPT-6-Luna/ }));
    expect(onChange).toHaveBeenCalledWith({ model: 'gpt-6-luna', reasoningEffort: 'high' });
  });
});

describe('the effort', () => {
  it('goes back to the default by choosing the level that is the default', async () => {
    const { user, onChange, trigger } = open(viewOf('codex'), { model: null, reasoningEffort: 'low' });
    await user.click(trigger);
    await user.click(await effortRow());
    await tap(user, within(await efforts()).getByRole('menuitemradio', { name: /^Medium/ }));
    expect(onChange).toHaveBeenCalledWith(DEFAULT);
  });

  it('has a row for a default that only the harness knows', async () => {
    const { user, trigger } = open(viewOf('fake'));
    await user.click(trigger);
    expect(await effortRow()).toHaveTextContent('EffortDefault');
    await user.click(await effortRow());
    expect(within(await efforts()).getByRole('menuitemradio', { name: /^Default/ })).toBeChecked();
  });

  it('is not there for a model without one', async () => {
    const { user, trigger } = open(viewOf('fake'), { model: 'fake-fast', reasoningEffort: null });
    await user.click(trigger);
    await screen.findByRole('menuitem', { name: 'Another model…' });
    expect(screen.queryByText('Effort')).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'More models' })).toBeNull();
  });

  it('says that it is locked, and at what', async () => {
    const { user, trigger } = open(viewOf('codex', { effortLocked: 'Locked for the whole organization' }));
    await user.click(trigger);
    const row = await effortRow();
    expect(row).toHaveAttribute('aria-disabled', 'true');
    expect(row).toHaveTextContent('EffortLocked for the whole organizationMedium');
  });
});

describe('the first models', () => {
  const ids = (models: HarnessModelsView['models']) => models.map(({ id }) => id);

  it('are those that can be chosen, in the order of the catalogue', () => {
    const { models } = viewOf('codex');
    const allowed = ['gpt-6-sol', 'gpt-5.5'];
    const locked = models.map((model) => ({ ...model, allowed: allowed.includes(model.id) }));
    const { first, more } = splitModels(viewOf('codex', { models: locked }), null);
    expect(ids(first)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-sol', 'gpt-5.5']);
    expect(more).toHaveLength(8);
  });

  it('are all of them when only one would be left', () => {
    const { models } = viewOf('codex');
    expect(splitModels(viewOf('codex', { models: models.slice(0, 5) }), null).more).toEqual([]);
    expect(splitModels(viewOf('codex', { models: models.slice(0, 6) }), null).more).toHaveLength(2);
  });
});
