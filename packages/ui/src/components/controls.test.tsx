import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../testing/index.ts';
import { Button, IconButton } from './button.tsx';
import { Checkbox, RadioGroup, RadioGroupItem, Switch } from './choice.tsx';
import { Field } from './field.tsx';
import { Input, SecretInput, SecretTextarea, Textarea } from './input.tsx';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select.tsx';

describe('Button', () => {
  it('runs on click, Enter and Space, and forwards its ref', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    render(
      <Button ref={ref} onClick={onClick}>
        Save
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Save' });
    expect(ref.current).toBe(button);
    expect(button).toHaveAttribute('type', 'button');
    await user.click(button);
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    expect(onClick).toHaveBeenCalledTimes(3);
  });

  it('does nothing while disabled', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Save
      </Button>,
    );
    await user.click(screen.getByRole('button'));
    await user.tab();
    expect(screen.getByRole('button')).not.toHaveFocus();
    expect(onClick).not.toHaveBeenCalled();
  });

  it('while loading is busy, keeps focus and name, and neither clicks nor submits', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const onSubmit = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" loading onClick={onClick}>
          Save
        </Button>
      </form>,
    );
    const button = screen.getByRole('button', { name: 'Save' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await user.click(button);
    await user.keyboard('{Enter}');
    expect(button).toHaveFocus();
    expect(onClick).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('gives a link its look with asChild', () => {
    render(
      <Button asChild variant="outline">
        <a href="/x">Open</a>
      </Button>,
    );
    expect(screen.getByRole('link', { name: 'Open' })).toHaveClass('border');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('names an icon button, also while loading', () => {
    render(
      <IconButton label="Delete" loading>
        x
      </IconButton>,
    );
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveAttribute('aria-busy', 'true');
  });
});

describe('Field', () => {
  it('connects label, hint and error to the control', async () => {
    const { container, rerender } = render(
      <Field label="Slug" hint="Lowercase only." required>
        <Input />
      </Field>,
    );
    const input = screen.getByRole('textbox', { name: 'Slug' });
    expect(input).toHaveAccessibleDescription('Lowercase only.');
    expect(input).toBeRequired();
    expect(input).toBeValid();

    rerender(
      <Field label="Slug" hint="Lowercase only." error="Already taken." required>
        <Input />
      </Field>,
    );
    expect(input).toBeInvalid();
    expect(input).toHaveAccessibleDescription('Lowercase only. Already taken.');
    expect(screen.getByRole('alert')).toHaveTextContent('Already taken.');
    expect(await axeViolations(container)).toEqual([]);
  });

  it('names a radio group and a select', () => {
    render(
      <>
        <Field label="Account">
          <RadioGroup>
            <RadioGroupItem value="a" label="Shared" />
          </RadioGroup>
        </Field>
        <Field label="Harness">
          <Select>
            <SelectTrigger>
              <SelectValue placeholder="Choose" />
            </SelectTrigger>
          </Select>
        </Field>
      </>,
    );
    expect(screen.getByRole('radiogroup', { name: 'Account' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Harness' })).toBeInTheDocument();
  });
});

describe('Input and Textarea', () => {
  it('accept typing, and not while disabled', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Input aria-label="Name" />
        <Input aria-label="Locked" disabled />
        <Textarea aria-label="Prompt" />
      </>,
    );
    await user.type(screen.getByLabelText('Name'), 'Ada');
    await user.type(screen.getByLabelText('Locked'), 'Ada');
    await user.type(screen.getByLabelText('Prompt'), 'one{Enter}two');
    expect(screen.getByLabelText('Name')).toHaveValue('Ada');
    expect(screen.getByLabelText('Locked')).toHaveValue('');
    expect(screen.getByLabelText('Prompt')).toHaveValue('one\ntwo');
  });

  it('auto-grow follows the content height, for typed and controlled values', async () => {
    const user = userEvent.setup();
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(50);
    const ref = createRef<HTMLTextAreaElement>();
    const { rerender } = render(<Textarea ref={ref} autoGrow aria-label="Prompt" />);
    const textarea = screen.getByRole('textbox');
    expect(ref.current).toBe(textarea);
    expect(textarea).toHaveStyle({ height: '50px' });
    height.mockReturnValue(80);
    await user.type(textarea, 'x');
    expect(textarea).toHaveStyle({ height: '80px' });
    height.mockReturnValue(50);
    rerender(<Textarea autoGrow aria-label="Prompt" />);
    expect(textarea).toHaveStyle({ height: '50px' });
    height.mockRestore();
  });
});

describe('Checkbox and Switch', () => {
  it.each([
    ['checkbox', Checkbox],
    ['switch', Switch],
  ] as const)('%s toggles with Space and by its label', async (role, Control) => {
    const user = userEvent.setup();
    render(
      <Field label="Notify me" layout="inline">
        <Control />
      </Field>,
    );
    const control = screen.getByRole(role, { name: 'Notify me' });
    await user.tab();
    expect(control).toHaveFocus();
    await user.keyboard(' ');
    expect(control).toBeChecked();
    await user.click(screen.getByText('Notify me'));
    expect(control).not.toBeChecked();
  });

  it.each([
    ['checkbox', Checkbox],
    ['switch', Switch],
  ] as const)('%s ignores input while disabled', async (role, Control) => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onCheckedChange = vi.fn();
    render(<Control disabled aria-label="Notify me" onCheckedChange={onCheckedChange} />);
    await user.click(screen.getByRole(role));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it('announces a partly selected checkbox', () => {
    render(<Checkbox checked="indeterminate" aria-label="All" />);
    expect(screen.getByRole('checkbox')).toBePartiallyChecked();
  });
});

it('RadioGroup moves with the arrow keys and skips disabled options', async () => {
  const user = userEvent.setup();
  render(
    <RadioGroup aria-label="Account" defaultValue="shared">
      <RadioGroupItem value="shared" label="Shared" description="Uses the shared key." />
      <RadioGroupItem value="none" label="None" disabled />
      <RadioGroupItem value="own" label="Own" />
    </RadioGroup>,
  );
  expect(screen.getByRole('radio', { name: 'Shared' })).toHaveAccessibleDescription('Uses the shared key.');
  await user.tab();
  // Held down, as a real key press is: Radix selects on focus only while an arrow key is down.
  await user.keyboard('{ArrowDown>}');
  expect(screen.getByRole('radio', { name: 'Own' })).toHaveFocus();
  expect(screen.getByRole('radio', { name: 'Own' })).toBeChecked();
});

describe('Select', () => {
  function Example({ disabled = false }: { disabled?: boolean }) {
    return (
      <Select disabled={disabled}>
        <SelectTrigger aria-label="Harness">
          <SelectValue placeholder="Choose" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="claude">Claude Code</SelectItem>
          <SelectItem value="antigravity" disabled>
            Antigravity
          </SelectItem>
          <SelectItem value="codex">Codex</SelectItem>
        </SelectContent>
      </Select>
    );
  }

  it('opens, moves and chooses with the keyboard, then returns focus', async () => {
    const user = userEvent.setup();
    render(<Example />);
    const trigger = screen.getByRole('combobox', { name: 'Harness' });
    await user.tab();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('option', { name: 'Claude Code' })).toHaveFocus();
    expect(await axeViolations(screen.getByRole('listbox'))).toEqual([]);
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('option', { name: 'Codex' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger).toHaveTextContent('Codex');
    expect(trigger).toHaveFocus();
  });

  it('does not open while disabled', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<Example disabled />);
    await user.click(screen.getByRole('combobox'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('secret fields', () => {
  it('hide what is typed, and ask browsers and password managers not to keep it', async () => {
    const { container } = render(
      <>
        <Field label="API key" error="Enter the key.">
          <SecretInput />
        </Field>
        <Field label="Login file" hint="The whole content.">
          <SecretTextarea />
        </Field>
      </>,
    );
    const key = screen.getByLabelText('API key');
    const file = screen.getByRole('textbox', { name: 'Login file' });
    expect(key).toHaveAttribute('type', 'password');
    expect(key).toBeInvalid();
    expect(file).toHaveClass('[-webkit-text-security:disc]');
    for (const field of [key, file]) {
      expect(field).toHaveAttribute('autocomplete', 'off');
      expect(field).toHaveAttribute('spellcheck', 'false');
    }
    expect(await axeViolations(container)).toEqual([]);
  });
});
