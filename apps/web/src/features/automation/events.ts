import {
  CreateEventSubscription,
  type EventDeliveryView,
  type EventSubscriptionView,
  PublicEventType,
} from '@yoke/contracts';
import type { BadgeProps } from '@yoke/ui';
import { sentence } from '../../lib/format.ts';

export const EVENT_TYPES: Record<PublicEventType, string> = {
  'session.created': 'A session was started, by a person or a program.',
  'session.ended': 'A session is over, and its machine is destroyed.',
  'turn.completed': 'The agent finished its answer to a message.',
  'turn.failed': 'The agent could not finish its answer.',
  'turn.interrupted': 'Somebody stopped the agent, or its machine was lost.',
  'approval.required': 'The agent waits for somebody to allow or deny a call.',
  'machine.status': 'A machine starts, is ready, stops or fails. These are many.',
};

export const EVENT_DELIVERY_STATUS: Record<
  EventDeliveryView['status'],
  { label: string; variant: BadgeProps['variant'] }
> = {
  pending: { label: 'Waiting', variant: 'info' },
  delivered: { label: 'Delivered', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
};

/** Why a delivery cannot be sent again now, or null. */
export function redeliveryProblem(
  { status }: Pick<EventDeliveryView, 'status'>,
  { enabled }: Pick<EventSubscriptionView, 'enabled'>,
): string | null {
  if (status === 'pending') return 'It is still being sent.';
  return enabled ? null : 'Enable the subscription to send it again.';
}

export interface SubscriptionValues {
  name: string;
  url: string;
  eventTypes: PublicEventType[];
  /** Empty: every project. */
  projectId: string;
  includeContent: boolean;
}
export type SubscriptionField = keyof SubscriptionValues;
export type SubscriptionProblems = Partial<Record<SubscriptionField, string>>;

export const NEW_SUBSCRIPTION: SubscriptionValues = {
  name: '',
  url: '',
  eventTypes: [],
  projectId: '',
  includeContent: false,
};

export const subscriptionValues = (subscription: EventSubscriptionView): SubscriptionValues => ({
  name: subscription.name,
  url: subscription.url,
  eventTypes: subscription.eventTypes,
  projectId: subscription.projectId ?? '',
  includeContent: subscription.includeContent,
});

export function subscriptionField(path: string): SubscriptionField | null {
  const [name = ''] = path.split('.');
  return name in NEW_SUBSCRIPTION ? (name as SubscriptionField) : null;
}

const MESSAGES: SubscriptionProblems = {
  name: 'Enter a name with at most 120 characters.',
  url: 'Enter a complete address, such as https://example.com/yoke.',
  eventTypes: 'Choose at least one.',
};

export type CheckedSubscription =
  { ok: true; input: CreateEventSubscription } | { ok: false; problems: SubscriptionProblems };

/** Whether the address is public is only known to the API. */
export function checkSubscription(values: SubscriptionValues): CheckedSubscription {
  const parsed = CreateEventSubscription.safeParse({
    ...values,
    url: values.url.trim(),
    eventTypes: PublicEventType.options.filter((type) => values.eventTypes.includes(type)),
    projectId: values.projectId === '' ? null : values.projectId,
  });
  if (parsed.success) return { ok: true, input: parsed.data };
  const problems: SubscriptionProblems = {};
  for (const { path, message } of parsed.error.issues) {
    const field = subscriptionField(path.map(String).join('.'));
    if (field) problems[field] ??= MESSAGES[field] ?? sentence(message);
  }
  return { ok: false, problems };
}
