import { type ComponentPropsWithRef, type ElementType, type FC, forwardRef } from 'react';
import { cn } from './cn.ts';

/** An element or component with our base classes. Props and ref pass through; `className` is merged. */
export function withClass<E extends ElementType>(
  element: E,
  baseClassName: string,
  displayName: string,
): FC<ComponentPropsWithRef<E>> {
  const Element: ElementType = element;
  const Component = forwardRef<unknown, { className?: string }>(({ className, ...props }, ref) => (
    <Element ref={ref} className={cn(baseClassName, className)} {...props} />
  ));
  Component.displayName = displayName;
  return Component as FC<unknown> as FC<ComponentPropsWithRef<E>>;
}
