import {
  type ComponentPropsWithoutRef,
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from 'react';
import { cn } from '../lib/cn.ts';
import { useFieldProps } from './field.tsx';

export const controlClassName = [
  'w-full rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs',
  // Safari on a phone zooms into a field with smaller text, and stays there.
  'pointer-coarse:text-base',
  'transition-colors pointer-fine:hover:border-muted-foreground/70 placeholder:text-muted-foreground',
  'disabled:cursor-not-allowed disabled:bg-muted disabled:opacity-60',
  'aria-invalid:border-destructive aria-invalid:focus-visible:outline-destructive',
].join(' ');

export type InputProps = ComponentPropsWithoutRef<'input'>;

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(props, ref) {
  const { className, ...rest } = useFieldProps(props);
  return <input ref={ref} className={cn(controlClassName, 'h-9 pointer-coarse:h-11', className)} {...rest} />;
});

export interface TextareaProps extends ComponentPropsWithoutRef<'textarea'> {
  /** Grows with its content. Limit it with a `max-h-*` class. */
  autoGrow?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(props, ref) {
  const { autoGrow = false, className, onInput, rows = 3, ...rest } = useFieldProps(props);
  const element = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle<HTMLTextAreaElement | null, HTMLTextAreaElement | null>(ref, () => element.current);

  const fit = () => {
    const node = element.current;
    if (!autoGrow || !node) return;
    node.style.height = 'auto';
    // scrollHeight leaves out the border, which the height includes.
    node.style.height = `${String(node.scrollHeight + node.offsetHeight - node.clientHeight)}px`;
  };
  // Every render, because a controlled value can change without an input event.
  useLayoutEffect(fit);

  return (
    <textarea
      ref={element}
      rows={rows}
      className={cn(controlClassName, 'py-2 pointer-coarse:min-h-11', autoGrow && 'resize-none', className)}
      onInput={(event) => {
        fit();
        onInput?.(event);
      }}
      {...rest}
    />
  );
});

const secretProps = {
  // No picture of it is left when its dialog closes, see `useAfterimage`.
  'data-secret': '',
  autoComplete: 'off',
  autoCapitalize: 'none',
  autoCorrect: 'off',
  spellCheck: false,
  // Password managers would offer to save a credential that belongs to a server.
  'data-1p-ignore': true,
  'data-lpignore': 'true',
} as const;

/** For a one-line credential. What is typed is never shown. */
export const SecretInput = forwardRef<HTMLInputElement, Omit<InputProps, 'type'>>(
  function SecretInput(props, ref) {
    return <Input ref={ref} {...secretProps} {...props} type="password" />;
  },
);

/** For a credential of several lines, such as the content of a login file. Shown as dots. */
export const SecretTextarea = forwardRef<HTMLTextAreaElement, Omit<TextareaProps, 'autoGrow'>>(
  function SecretTextarea({ className, ...props }, ref) {
    return (
      <Textarea
        ref={ref}
        {...secretProps}
        className={cn('font-mono break-all [-webkit-text-security:disc]', className)}
        {...props}
      />
    );
  },
);
