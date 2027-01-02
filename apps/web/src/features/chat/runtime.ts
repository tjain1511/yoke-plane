import { type AppendMessage, type ThreadMessageLike, useExternalStoreRuntime } from '@assistant-ui/react';
import type { ActivityPart, AssistantPart, TimelineItem } from './timeline.ts';

/**
 * The bridge to assistant-ui. Our timeline stays the only state: each item becomes one message of the
 * library, carrying the item itself, and the components read that.
 */
type MessagePart = Exclude<ThreadMessageLike['content'], string>[number];

/** Subagents that follow each other are one part, so that they are shown as the group they are. */
function toParts(parts: readonly AssistantPart[]): MessagePart[] {
  const shown: MessagePart[] = [];
  let agents: ActivityPart[] | undefined;
  for (const part of parts) {
    if (part.type !== 'activity') {
      agents = undefined;
      shown.push(toPart(part));
    } else if (agents && part.activity.kind === 'subagent') {
      agents.push(part);
    } else {
      const group = [part];
      agents = part.activity.kind === 'subagent' ? group : undefined;
      shown.push({ type: 'data-activities', id: part.key, data: group });
    }
  }
  return shown;
}

function toPart(part: Exclude<AssistantPart, ActivityPart>): MessagePart {
  switch (part.type) {
    case 'text':
      return { type: 'text', text: part.text };
    case 'tool':
      return {
        type: 'tool-call',
        toolCallId: part.key,
        toolName: `${part.connector}/${part.tool}`,
        args: {},
        artifact: part,
      };
    case 'approval':
      return { type: 'data-approval', id: part.key, data: part };
    case 'question':
      return { type: 'data-question', id: part.key, data: part };
    case 'denied':
      return { type: 'data-denied', id: part.key, data: part };
    case 'skill':
      return { type: 'data-skill', id: part.key, data: part };
    case 'command':
      return { type: 'data-command', id: part.key, data: part };
    case 'hook':
      return { type: 'data-hook', id: part.key, data: part };
    case 'compacted':
      return { type: 'data-compacted', id: part.key, data: part };
  }
}

const isStreaming = (parts: readonly AssistantPart[]) =>
  parts.some((part) => part.type === 'text' && part.streaming);

export function toThreadMessage(item: TimelineItem): ThreadMessageLike {
  const common = { id: item.key, metadata: { custom: { item } } };
  switch (item.kind) {
    case 'user':
      return { ...common, role: 'user', content: item.body };
    case 'assistant':
      return {
        ...common,
        role: 'assistant',
        content: toParts(item.parts),
        // The library passes this on to the last part, which is where text grows.
        status: isStreaming(item.parts) ? { type: 'running' } : { type: 'complete', reason: 'stop' },
      };
    case 'notice':
      return { ...common, role: 'system', content: item.notice.type };
  }
}

const nothing = () => undefined;

const textOf = (message: AppendMessage) =>
  message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');

export interface ChatRuntimeOptions {
  items: readonly TimelineItem[];
  isRunning: boolean;
  /** A message can be sent while something runs. It waits on the server. */
  queues?: boolean;
  isDisabled: boolean;
  onSend: (text: string) => void;
}

export function useChatRuntime({ items, isRunning, queues = false, isDisabled, onSend }: ChatRuntimeOptions) {
  const send = (message: AppendMessage) => {
    onSend(textOf(message));
  };
  return useExternalStoreRuntime<TimelineItem>({
    messages: items,
    convertMessage: toThreadMessage,
    isRunning,
    isDisabled,
    // The server has the queue, and the conversation shows what is in it. The library only has to let go.
    ...(queues && {
      queue: {
        ...{ items: [], steerItems: [], enqueue: send, steer: send },
        ...{ move: nothing, edit: nothing, remove: nothing },
      },
    }),
    onNew: (message) => {
      send(message);
      return Promise.resolve();
    },
  });
}
