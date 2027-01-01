import type { Attachment, MessageAbout } from '@yoke/contracts';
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

/** The composers on the screen. The text in one is its own, so it has to add to it itself. */
const composers = new Map<string, (text: string) => void>();

/** Adds words at the end of what is being written, or of what is kept until its composer is there. */
export function addToDraft(key: string, words: string) {
  const before = readDraft(key);
  const text = `${before}${before === '' || /\s$/.test(before) ? '' : ' '}${words} `;
  const setText = composers.get(key);
  if (setText) setText(text);
  else writeDraft(key, text);
}

export function onDraftChanged(key: string, setText: (text: string) => void): () => void {
  composers.set(key, setText);
  return () => {
    if (composers.get(key) === setText) composers.delete(key);
  };
}

export function clearDrafts() {
  drafts.clear();
  clearImages();
}

/** What somebody sends. With images, the text can be empty. */
export interface Outgoing {
  body: string;
  attachments: readonly Attachment[];
  /** The subagent or the command that it is about. */
  about?: MessageAbout | undefined;
  /** It answers a question of the agent, which may wait for nothing else. */
  sendNow?: boolean | undefined;
}

/** The message a session was started with, so that it is on screen before the session's events are. */
const firstMessages = new Map<string, Outgoing>();

export const firstMessageOf = (sessionId: string) => firstMessages.get(sessionId);
export const rememberFirstMessage = (sessionId: string, message: Outgoing) =>
  firstMessages.set(sessionId, message);
export const forgetFirstMessage = (sessionId: string) => firstMessages.delete(sessionId);
