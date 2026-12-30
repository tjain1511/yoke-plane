import type {
  SignatureScheme,
  WebhookDeliveryStatus,
  WebhookEndpointView,
  WebhookMode,
} from '@yoke/contracts';
import type { BadgeProps } from '@yoke/ui';

export const SCHEME_NAMES: Record<SignatureScheme, string> = {
  yoke_v1: 'Yoke signature',
  github: 'GitHub signature',
};
export const MODE_NAMES: Record<WebhookMode, string> = {
  new_session: 'A new session for every delivery',
  message_to_session_by_key: 'One session for every key',
};
export const DEFAULT_DELIVERY_HEADERS: Record<SignatureScheme, string> = {
  yoke_v1: 'yoke-delivery-id',
  github: 'x-github-delivery',
};

export const DELIVERY_STATUS: Record<
  WebhookDeliveryStatus,
  { label: string; variant: BadgeProps['variant'] }
> = {
  processing: { label: 'Processing', variant: 'info' },
  accepted: { label: 'Accepted', variant: 'success' },
  refused: { label: 'Refused', variant: 'warning' },
  failed: { label: 'Failed', variant: 'destructive' },
};

export const webhookUrl = (origin: string, { path }: Pick<WebhookEndpointView, 'path'>) => `${origin}${path}`;

/** How to send a signed delivery from a shell. The secret is a variable: it is never shown again. */
export function signingExample(url: string, scheme: SignatureScheme, deliveryIdHeader: string): string {
  const [setup, signature] =
    scheme === 'yoke_v1'
      ? [
          `T=$(date +%s)
SIGNATURE=$(printf '%s.%s' "$T" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -r | cut -d' ' -f1)`,
          'Yoke-Signature: t=$T,v1=$SIGNATURE',
        ]
      : [
          `SIGNATURE=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -r | cut -d' ' -f1)`,
          'X-Hub-Signature-256: sha256=$SIGNATURE',
        ];
  return `SECRET=whsec_…   # the signing secret
BODY='{"issue": {"number": 7, "title": "It is broken"}}'
${setup}
curl -sS "${url}" -H 'Content-Type: application/json' \\
  -H "${signature}" -H '${deliveryIdHeader}: issue-7-opened' -d "$BODY"`;
}
