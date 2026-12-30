/** Where the focus goes when the control that had it disappears. */
export const COMPOSER_INPUT_ID = 'chat-composer';
export const approvalCardId = (approvalId: string) => `approval-${approvalId}`;

export function focusComposer() {
  document.getElementById(COMPOSER_INPUT_ID)?.focus();
}

/** After an answer: the next question, or else the composer. */
export function focusNextApproval() {
  const next = document.querySelector<HTMLElement>('[id^="approval-"]');
  if (next) next.focus();
  else focusComposer();
}
