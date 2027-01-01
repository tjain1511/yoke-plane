import { createContext, useContext } from 'react';
import type { AgentAnswers, HarnessModelsView, MachineView, Session } from '@yoke/contracts';
import type { SessionAccess } from '../../lib/access.ts';
import type { ConnectorNames } from '../connectors/connectors.ts';
import type { Modes } from '../models/modes.ts';
import type { TimelineItem, Turn, UserItem } from './timeline.ts';

export interface MessageWait {
  /** When the agent gets it. */
  note: string;
  /** Lets the agent read it after the step that it is on. Null: that cannot be done. */
  sendNow: (() => Promise<void>) | null;
  /** Takes it back. Null: this person may not, or it is on its way. */
  takeBack: (() => Promise<void>) | null;
}

export interface ChatContextValue {
  session: Session;
  access: SessionAccess;
  /** What people call the connectors, by the name that tool calls have. */
  connectors: ConnectorNames;
  /** Where the settings of a connector are, by the same name. */
  connectorIds: ReadonlyMap<string, string>;
  /** The models of the session's harness, once they are loaded. */
  models: HarnessModelsView | undefined;
  /** Its permission modes, as this session can use them. */
  modes: Modes | undefined;
  /** Where the page gets an image of the session from. */
  imageUrl: (attachmentId: string) => string;
  /** The turn whose model and mode are shown below an item: what the agent said last in it. */
  shownTurn: (item: TimelineItem) => Turn | undefined;
  /** Whether a new message can be sent now, so that "Retry" can be offered. */
  canSend: boolean;
  answerApproval: (approvalId: string, decision: 'allow' | 'deny', answers?: AgentAnswers) => Promise<void>;
  /** The keys of those that the next message answers. */
  openQuestions: ReadonlySet<string>;
  /** Sends a message of the person. Null: not from here. */
  say: ((text: string) => void) | null;
  /** What a message waits for, as long as it waits for the turn that runs. */
  waitOf: (item: UserItem) => MessageWait | null;
  /** Tries a message again that did not reach the server, as the same request. */
  resend: (key: string) => void;
  discard: (key: string) => void;
  /** Sends the last message of the person again, as a new message. */
  repeatLastMessage: () => void;
  /** The turn whose failure is the latest news; only that one can be retried. */
  retryableTurnId: string | null;
  /** What the newest line about the machine says of it. */
  latestMachine: MachineView | null;
}

export const ChatContext = createContext<ChatContextValue | null>(null);

export function useChat(): ChatContextValue {
  const value = useContext(ChatContext);
  if (!value) throw new Error('useChat must be used inside ChatThread');
  return value;
}
