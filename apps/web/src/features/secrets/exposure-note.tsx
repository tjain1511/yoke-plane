import type { SecretAvailability } from '@yoke/contracts';
import { Alert } from '@yoke/ui';
import { useSettings } from '../../api/governance-queries.ts';
import { useOrg } from '../shell/org-context.ts';
import { EXPOSURE } from './secrets.ts';

/** Who can read what sessions get, as it applies to the sessions of the person. */
export function ExposureNote() {
  const { slug } = useOrg();
  const settings = useSettings(slug, { scope: 'user' });
  const value = settings.data?.settings.find(({ key }) => key === 'secrets.availability')?.effective.value;
  const availability: SecretAvailability = value === 'turn' ? 'turn' : 'machine';
  return <Alert title="Sessions can read what you give them">{EXPOSURE[availability]}</Alert>;
}
