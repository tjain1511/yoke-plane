import {
  AccountLimits,
  type CreateInvitation,
  type HarnessAccountMode,
  Invitation,
  Member,
  page,
  RefreshedLimits,
  type Role,
  type RollbackSettings,
  SessionUsage,
  type SettingChange,
  SettingsHistoryEntry,
  SettingsPreview,
  SettingsView,
  type UsageGroupBy,
  UsageReport,
} from '@yoke/contracts';
import { z } from 'zod';
import { API_BASE, type ApiRequest, orgPath, withQuery } from './client.ts';

/** Whose settings somebody looks at. A session's own are not edited anywhere. */
export type SettingsPlace =
  { scope: 'organization' | 'user' | 'platform' } | { scope: 'project'; projectId: string };

const HistoryPage = page(SettingsHistoryEntry);
const MemberPage = page(Member);
const InvitationPage = page(Invitation);
const LimitsPage = page(AccountLimits);
export type MemberPage = z.infer<typeof MemberPage>;
export interface UsageFilter {
  groupBy: UsageGroupBy;
  owner: 'me' | 'all';
  /** Only the tokens of turns with such an account. */
  accountMode?: HarnessAccountMode;
}

const segment = encodeURIComponent;
const settingsPath = (org: string, { scope }: SettingsPlace) =>
  scope === 'platform' ? `${API_BASE}/platform/settings` : `${orgPath(org)}/settings`;
const scopeIdOf = (place: SettingsPlace) => (place.scope === 'project' ? place.projectId : undefined);
const bodyFor = (place: SettingsPlace, changes: SettingChange[]) => ({
  changes,
  ...(place.scope !== 'platform' && { scope: place.scope }),
  ...(place.scope === 'project' && { scopeId: place.projectId }),
});

/** Settings, usage and members, as a part of the API client. */
export const governanceCalls = (send: ApiRequest) => ({
  settings: (org: string, place: SettingsPlace, signal?: AbortSignal) =>
    send(
      'GET',
      withQuery(settingsPath(org, place), {
        projectId: scopeIdOf(place),
        userId: place.scope === 'user' ? 'me' : undefined,
      }),
      { schema: SettingsView, signal },
    ),
  /** Changes nothing. What is refused is in the answer, not an error. */
  previewSettings: (org: string, place: SettingsPlace, changes: SettingChange[]) =>
    send('POST', `${settingsPath(org, place)}/preview`, {
      schema: SettingsPreview,
      body: bodyFor(place, changes),
    }),
  updateSettings: (org: string, place: SettingsPlace, changes: SettingChange[]) =>
    send('PUT', settingsPath(org, place), { schema: SettingsView, body: bodyFor(place, changes) }),
  settingsHistory: (org: string, place: SettingsPlace, cursor: string | undefined, signal?: AbortSignal) =>
    send(
      'GET',
      withQuery(`${settingsPath(org, place)}/history`, {
        scope: place.scope === 'platform' ? undefined : place.scope,
        scopeId: scopeIdOf(place),
        cursor,
        limit: '20',
      }),
      { schema: HistoryPage, signal },
    ),
  /** Changes nothing, like `previewSettings`. */
  previewRollback: (org: string, place: SettingsPlace, body: RollbackSettings, signal?: AbortSignal) =>
    send('POST', `${settingsPath(org, place)}/rollback/preview`, { schema: SettingsPreview, body, signal }),
  rollbackSettings: (org: string, place: SettingsPlace, body: RollbackSettings) =>
    send('POST', `${settingsPath(org, place)}/rollback`, { schema: SettingsView, body }),

  usage: (org: string, { groupBy, owner, accountMode }: UsageFilter, signal?: AbortSignal) =>
    send('GET', withQuery(`${orgPath(org)}/usage`, { groupBy, owner, accountMode }), {
      schema: UsageReport,
      signal,
    }),
  sessionUsage: (org: string, sessionId: string, signal?: AbortSignal) =>
    send('GET', `${orgPath(org)}/sessions/${segment(sessionId)}/usage`, { schema: SessionUsage, signal }),
  /** What is known of the plans of subscriptions. */
  accountLimits: (org: string, owner: 'me' | 'all', signal?: AbortSignal) =>
    send('GET', withQuery(`${orgPath(org)}/harness-accounts/limits`, { owner }), {
      schema: LimitsPage,
      signal,
    }),
  /** Asks the vendor. Answers with what is known, whatever comes of it. */
  refreshLimits: (org: string, accountId: string) =>
    send('POST', `${orgPath(org)}/harness-accounts/${segment(accountId)}/limits/refresh`, {
      schema: RefreshedLimits,
    }),

  members: (org: string, cursor: string | undefined, signal?: AbortSignal) =>
    send('GET', withQuery(`${orgPath(org)}/members`, { cursor, limit: '50' }), {
      schema: MemberPage,
      signal,
    }),
  updateMember: (org: string, userId: string, role: Role) =>
    send('PATCH', `${orgPath(org)}/members/${segment(userId)}`, { schema: Member, body: { role } }),
  removeMember: (org: string, userId: string) =>
    send('DELETE', `${orgPath(org)}/members/${segment(userId)}`, { schema: z.unknown() }),
  invitations: (org: string, cursor: string | undefined, signal?: AbortSignal) =>
    send('GET', withQuery(`${orgPath(org)}/invitations`, { cursor, limit: '20' }), {
      schema: InvitationPage,
      signal,
    }),
  createInvitation: (org: string, body: CreateInvitation, idempotencyKey: string) =>
    send('POST', `${orgPath(org)}/invitations`, { schema: Invitation, body, idempotencyKey }),
  revokeInvitation: (org: string, invitationId: string) =>
    send('DELETE', `${orgPath(org)}/invitations/${segment(invitationId)}`, { schema: z.unknown() }),
});
