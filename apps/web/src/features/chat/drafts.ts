import type { Attachment } from '@yoke/contracts';
import { clearImages } from '../attachments/image-drafts.ts';

/** Unsent text per composer, kept while the page is open. Forgotten when the person signs out. */
const drafts = new Map<string, string>();

/** The composer of a session has the session's ID, the one for a new chat this. */
export const newChatDraft = (org: string) => `new:${org}`;

export const readDraft = (key: string) => drafts.get(key) ?? '';

export function writeDraft(key: string, text: string) {
  if (text === '') drafts.delete(key);
  else drafts.set(key, text);
}

export function clearDrafts() {
  drafts.clear();
  clearImages();
}

/** What somebody sends. With images, the text can be empty. */
export interface Outgoing {
  body: string;
  attachments: readonly Attachment[];
}

/** The message a session was started with, so that it is on screen before the session's events are. */
const firstMessages = new Map<string, Outgoing>();

export const firstMessageOf = (sessionId: string) => firstMessages.get(sessionId);
export const rememberFirstMessage = (sessionId: string, message: Outgoing) =>
  firstMessages.set(sessionId, message);
export const forgetFirstMessage = (sessionId: string) => firstMessages.delete(sessionId);
