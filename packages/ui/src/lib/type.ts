/** What a text is for says how it looks. Use one of these instead of a size of your own. */
export const TYPE = {
  /** The one title of a page. */
  page: 'text-2xl font-semibold tracking-tight',
  /** The title of a dialog. */
  dialog: 'text-lg font-semibold tracking-tight',
  /** A section of a page, or a card. */
  section: 'text-base font-semibold tracking-tight',
  /** A field, a row, a button. */
  label: 'text-sm font-medium',
  body: 'text-sm',
  /** What comes second: a time, a hint, a count. */
  meta: 'text-xs text-muted-foreground',
} as const;
