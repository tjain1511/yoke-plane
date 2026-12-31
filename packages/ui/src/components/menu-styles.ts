/** Shared by the floating surfaces and their items: dropdown menu, select, popover. */
export const surfaceClassName = [
  'z-(--z-popover) rounded-lg border border-border bg-popover text-popover-foreground shadow-md',
  'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
].join(' ');

export const menuItemClassName = [
  'relative flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm select-none pointer-coarse:min-h-11',
  'data-highlighted:bg-accent data-highlighted:text-accent-foreground active:bg-accent focus-visible:-outline-offset-2',
  'data-disabled:pointer-events-none data-disabled:opacity-50',
  '[&_svg]:size-4 [&_svg]:shrink-0',
].join(' ');

export const menuLabelClassName = 'px-2 py-1.5 text-xs font-medium text-muted-foreground';
export const menuSeparatorClassName = '-mx-1 my-1 h-px bg-border';
export const destructiveItemClassName =
  'text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive';
