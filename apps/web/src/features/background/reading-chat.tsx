import type { Session } from '@yoke/contracts';
import { type ReactNode, useMemo } from 'react';
import type { SessionAccess } from '../../lib/access.ts';
import { useServices } from '../../services.tsx';
import { ChatContext, type ChatContextValue } from '../chat/chat-context.ts';
import { useConnectorNames } from '../connectors/use-connector-names.ts';

const nothing = () => undefined;
const NO_QUESTIONS: ReadonlySet<string> = new Set();

/** Lets the parts of a conversation be shown outside of it: to read, and to answer what an agent asks. */
export function ReadingChat({
  org,
  session,
  access,
  children,
}: {
  org: string;
  session: Session;
  access: SessionAccess;
  children: ReactNode;
}) {
  const { api, imageUrl } = useServices();
  const { names: connectors, ids: connectorIds } = useConnectorNames(org, session.id);
  const value = useMemo<ChatContextValue>(
    () => ({
      ...{ session, access, connectors, connectorIds },
      ...{ models: undefined, modes: undefined, shownTurn: nothing, canSend: false, retryableTurnId: null },
      ...{ resend: nothing, discard: nothing, repeatLastMessage: nothing, latestMachine: null },
      ...{ openQuestions: NO_QUESTIONS, say: null, waitOf: () => null },
      imageUrl: (id) => imageUrl(org, session.id, id),
      answerApproval: async (approvalId, decision, answers) => {
        await api.answerApproval(org, session.id, approvalId, { decision, answers });
      },
    }),
    [api, imageUrl, org, session, access, connectors, connectorIds],
  );
  return <ChatContext value={value}>{children}</ChatContext>;
}
