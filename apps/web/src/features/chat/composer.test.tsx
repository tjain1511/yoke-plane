import { AssistantRuntimeProvider } from '@assistant-ui/react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axeViolations } from '@yoke/ui/testing';
import { expect, it, vi } from 'vitest';
import type { ComposerImages } from '../attachments/use-composer-images.ts';
import { Composer, type ComposerProps } from './composer.tsx';
import { clearDrafts } from './drafts.ts';
import { useChatRuntime } from './runtime.ts';

const nothing = () => undefined;
const NO_IMAGES: ComposerImages = {
  ...{ items: [], unavailable: null, problem: null, notice: null, dropping: false },
  ...{ add: nothing, remove: nothing, onPaste: nothing, take: () => [], giveBack: nothing },
  ...{ discard: nothing, moveTo: nothing },
};

function Example({ onSend, ...props }: { onSend: (text: string) => void } & Partial<ComposerProps>) {
  const runtime = useChatRuntime({
    ...{ items: [], isRunning: props.isRunning ?? false, isDisabled: false, onSend },
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Composer
        {...{ draftKey: 'test', images: NO_IMAGES, disabledReason: null, isRunning: false, onStop: null }}
        {...{ stopping: false, suggestDirectives: false, choices: null }}
        {...props}
      />
      <button type="button">After</button>
    </AssistantRuntimeProvider>
  );
}

function open(props: Partial<ComposerProps> = {}) {
  clearDrafts();
  const sent = vi.fn<(text: string) => void>();
  const { container } = render(<Example onSend={sent} {...props} />);
  const input = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  const layer = () => container.querySelector('[data-layer]');
  /** What is shown as something other than text. */
  const styled = (kind: string) =>
    [...container.querySelectorAll(`[data-token=${kind}]`)].map(({ textContent }) => textContent);
  return { user: userEvent.setup(), sent, input, layer, styled, container };
}

it('styles Markdown while it is typed, and sends exactly what was typed', async () => {
  const { user, sent, input, layer, styled, container } = open();
  await user.type(input, 'Run `npm test`, **now** _please_');
  expect(styled('code')).toEqual(['`npm test`']);
  expect(styled('strong')).toEqual(['**now**']);
  expect(styled('emphasis')).toEqual(['_please_']);
  // The layer has the same characters as the field, so that the caret is where it seems to be.
  expect(layer()).toHaveTextContent(input.value);
  expect(layer()).toHaveAttribute('aria-hidden', 'true');
  expect(await axeViolations(container)).toEqual([]);
  await user.keyboard('{Enter}');
  expect(sent.mock.calls).toEqual([['Run `npm test`, **now** _please_']]);
  expect(input).toHaveValue('');
});

it('takes Enter as a new line within a code block, and sends behind it', async () => {
  const { user, sent, input, styled } = open();
  await user.type(input, '```js{Enter}');
  expect(input).toHaveValue('```js\n');
  expect(input).toHaveAccessibleDescription(/Enter for a new line, (Ctrl\+|⌘)Enter to send/);
  await user.keyboard('a(){Enter}b(){Enter}```');
  expect(styled('fence')).toEqual(['```js\na()\nb()\n```']);
  expect(input).toHaveAccessibleDescription('Enter to send, Shift+Enter for a new line');
  expect(sent).not.toHaveBeenCalled();
  await user.keyboard('{Enter}');
  expect(sent.mock.calls).toEqual([['```js\na()\nb()\n```']]);
});

it('sends from within a code block with Ctrl+Enter or the button', async () => {
  const { user, sent, input } = open();
  await user.type(input, '```{Enter}a{Control>}{Enter}{/Control}');
  expect(sent.mock.calls).toEqual([['```\na']]);
  await user.type(input, '```{Enter}b');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(sent.mock.calls[1]).toEqual(['```\nb']);
});

it('indents with Tab in a code block only, and lets the focus go on after Escape', async () => {
  const { user, input } = open();
  await user.type(input, '```{Enter}{Tab}a');
  expect(input).toHaveValue('```\n  a');
  await user.keyboard('{Shift>}{Tab}{/Shift}');
  expect(input).toHaveValue('```\na');
  expect(input).toHaveFocus();
  await user.keyboard('{Escape}{Tab}');
  expect(input).toHaveValue('```\na');
  expect(input).not.toHaveFocus();
  await user.clear(input);
  await user.type(input, 'a{Tab}');
  expect(input).toHaveValue('a');
  expect(input).not.toHaveFocus();
});

it('puts marks around what is selected', async () => {
  const { user, input } = open();
  await user.type(input, 'fix the test');
  input.setSelectionRange(8, 12);
  await user.keyboard('`');
  expect(input).toHaveValue('fix the `test`');
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe('test');
  input.setSelectionRange(0, 3);
  await user.keyboard('{Control>}b{/Control}');
  expect(input).toHaveValue('**fix** the `test`');
  await user.keyboard('{Control>}b{/Control}{Control>}i{/Control}');
  expect(input).toHaveValue('_fix_ the `test`');
});

it('leaves Ctrl+B to the page while there is no text', async () => {
  const { user, input } = open();
  const pressed = vi.fn<(prevented: boolean) => void>();
  const listen = (event: KeyboardEvent) => {
    if (event.key === 'b') pressed(event.defaultPrevented);
  };
  document.addEventListener('keydown', listen);
  await user.click(input);
  await user.keyboard('{Control>}b{/Control}');
  expect(input).toHaveValue('');
  await user.keyboard('a{Control>}b{/Control}');
  document.removeEventListener('keydown', listen);
  expect(pressed.mock.calls).toEqual([[false], [true]]);
  expect(input).toHaveValue('a****');
});

it('keeps the keys of an input method for it', () => {
  const { sent, input } = open();
  fireEvent.change(input, { target: { value: '```\nに' } });
  input.setSelectionRange(5, 5);
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  // Safari ends the composition first and says so with this code.
  fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
  expect(input).toHaveValue('```\nに');
  fireEvent.change(input, { target: { value: 'に' } });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(sent).not.toHaveBeenCalled();
});

it('keeps the lines and the indentation of pasted code', async () => {
  const { user, sent, input } = open();
  await user.click(input);
  await user.paste('```py\ndef f():\n    return 1\n```');
  expect(input).toHaveValue('```py\ndef f():\n    return 1\n```');
  await user.keyboard('{Enter}');
  expect(sent.mock.calls).toEqual([['```py\ndef f():\n    return 1\n```']]);
});

it('goes on in a code block while the agent works', async () => {
  const { user, sent, input } = open({ isRunning: true });
  await user.type(input, '```{Enter}a');
  expect(input).toHaveValue('```\na');
  expect(sent).not.toHaveBeenCalled();
  expect(input).toHaveAccessibleDescription(/^It can be sent when the agent is done/);
});

it('sends while something that an answered turn left goes on, and can stop that too', async () => {
  const onStop = vi.fn();
  const { user, sent, input } = open({ sendNote: 'Your message ends the background tasks', onStop });
  expect(input).toHaveAccessibleDescription('Your message ends the background tasks');
  await user.type(input, 'And now?');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(sent.mock.calls).toEqual([['And now?']]);
  await user.click(screen.getByRole('button', { name: 'Stop' }));
  expect(onStop).toHaveBeenCalledOnce();
});

it('says why nothing can be written', () => {
  const { input } = open({ disabledReason: 'Only its owner can send messages.' });
  expect(input).toBeDisabled();
  expect(input).toHaveAccessibleDescription('Only its owner can send messages.');
});

it('offers the commands of plugins, and sends only a whole one', async () => {
  const command = (name: string, usage = name) => ({
    command: name,
    usage,
    description: `Synthetic ${name}`,
  });
  const commands = [command('/demo:ship', '/demo:ship [ticket]'), command('/demo:plan')];
  const { user, sent, input, container } = open({ commands });
  await user.type(input, '/');
  const list = screen.getByRole('listbox', { name: 'Commands' });
  expect(within(list).getAllByRole('option')).toHaveLength(2);
  expect(await axeViolations(container)).toEqual([]);
  await user.type(input, 'sh');
  await user.keyboard('{Enter}');
  expect(sent).not.toHaveBeenCalled();
  expect(input).toHaveValue('/demo:ship ');
  expect(screen.queryByRole('listbox')).toBeNull();
  await user.type(input, '42{Enter}');
  expect(sent).toHaveBeenCalledWith('/demo:ship 42');
  // One that is written out is sent as it is.
  await user.type(input, '/demo:plan{Enter}');
  expect(sent).toHaveBeenLastCalledWith('/demo:plan');
});
