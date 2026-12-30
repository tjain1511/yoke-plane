import { type EffectiveSessionSettings, type ResolvedSetting, ToolEffect } from '@yoke/contracts';
import { formatDuration } from '../../lib/format.ts';

const describeSource = (scope: string | undefined) =>
  scope === undefined ? '' : scope === 'platform' ? 'platform default' : `set by the ${scope}`;

/** `allow` leaves it to the permission mode, which changes during a session. */
const BUILT_IN: Record<ToolEffect, string> = {
  allow: 'follow the permission mode',
  ask: 'always ask',
  deny: 'denied',
};

export interface EffectiveSetting {
  name: string;
  value: string;
  source: string;
}

/** The clocks that apply to a session, with where each value came from. */
export const effectiveSettings = ({
  idleTimeoutSeconds,
  maxLifetimeSeconds,
  sources,
  settings = {},
}: EffectiveSessionSettings): EffectiveSetting[] => [
  {
    name: 'Pauses when idle for',
    value: formatDuration(idleTimeoutSeconds),
    source: describeSource(sources['vm.idle_timeout']),
  },
  {
    name: 'Machine is destroyed after',
    value: formatDuration(maxLifetimeSeconds),
    source: describeSource(sources['vm.max_lifetime']),
  },
  // Sessions from before these were recorded do not say what applies.
  ...more('Approvals wait for', settings['session.approvalTimeoutSeconds'], (value) =>
    formatDuration(Number(value)),
  ),
  ...more('Built-in tools', settings['tools.builtinEffect'], (value) => {
    const effect = ToolEffect.safeParse(value);
    return effect.success ? BUILT_IN[effect.data] : String(value);
  }),
];

const more = (
  name: string,
  setting: ResolvedSetting | undefined,
  format: (value: unknown) => string,
): EffectiveSetting[] =>
  setting ? [{ name, value: format(setting.value), source: describeSource(setting.source) }] : [];
