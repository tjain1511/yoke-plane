import { Link } from '@tanstack/react-router';
import { Button, Tooltip } from '@yoke/ui';
import { Plus } from 'lucide-react';
import { useOrg } from '../shell/org-context.ts';
import { NEW_CHAT_ARIA_KEYS, newChatKeys } from './shortcut.ts';

export function NewChatButton() {
  const { slug } = useOrg();
  return (
    <Tooltip content={`Start a chat (${newChatKeys()})`}>
      <Button asChild>
        <Link to="/o/$orgSlug/new" params={{ orgSlug: slug }} aria-keyshortcuts={NEW_CHAT_ARIA_KEYS}>
          <Plus aria-hidden />
          New chat
        </Link>
      </Button>
    </Tooltip>
  );
}
