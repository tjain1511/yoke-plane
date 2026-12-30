import type { SettingsPreview, SettingView } from '@yoke/contracts';
import { Alert } from '@yoke/ui';
import { describeChange, describeRejection, type Names, TIMINGS } from './setting-text.ts';

type Affected = SettingsPreview['affected'][number];

const counted = (count: number, one: string, many: string) => `${String(count)} ${count === 1 ? one : many}`;

/** Who holds a value that would stop to count. Null when nobody does. */
function heldBelow({ organizations, projects, users }: Affected): string | null {
  const parts = [
    organizations > 0 && counted(organizations, 'organization', 'organizations'),
    projects > 0 && counted(projects, 'project', 'projects'),
    users > 0 && counted(users, 'user', 'users'),
  ].filter((part) => part !== false);
  if (parts.length === 0) return null;
  const total = organizations + projects + users;
  const list = new Intl.ListFormat('en').format(parts);
  return `${list} ${total === 1 ? 'has a value of its own that is' : 'have values of their own that are'} overruled or cut down.`;
}

const heldBySessions = ({ openSessions }: Affected): string | null =>
  openSessions === 0
    ? null
    : `${counted(openSessions, 'open session was', 'open sessions were')} created with another value and ${openSessions === 1 ? 'keeps' : 'keep'} it. End ${openSessions === 1 ? 'it' : 'them'} if that must not go on.`;

/** What the API says would happen. */
export function PreviewResult({
  preview: { changes, rejections, affected },
  settings,
  names,
}: {
  preview: SettingsPreview;
  settings: readonly SettingView[];
  names: Names;
}) {
  const settingOf = (key: string) => settings.find((setting) => setting.key === key);
  const refused = rejections.flatMap((rejection) => {
    const setting = settingOf(rejection.key);
    return setting ? [{ rejection, setting }] : [];
  });
  if (refused.length > 0) {
    return (
      <Alert variant="destructive" title="This change is refused">
        <ul className="grid gap-1">
          {refused.map(({ rejection, setting }) => (
            <li key={rejection.key}>{describeRejection(rejection, setting, names)}</li>
          ))}
        </ul>
      </Alert>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-4">
      {changes.length === 0 && (
        <p className="text-sm">What applies stays the same. Only where the value comes from changes.</p>
      )}
      <ul aria-label="What changes" className="grid gap-4 empty:hidden">
        {changes.map(({ key, before, after }) => {
          const setting = settingOf(key);
          if (!setting) return null;
          const lines = describeChange(setting, before, after, names);
          return (
            <li key={key} className="grid gap-1 rounded-lg border border-border p-3 text-sm">
              <span className="text-xs text-muted-foreground">{setting.title}</span>
              {(lines.length > 0 ? lines : ['What applies stays the same.']).map((line) => (
                <span key={line} className="font-medium wrap-anywhere">
                  {line}
                </span>
              ))}
              <span className="text-xs text-muted-foreground">{TIMINGS[setting.timing]}</span>
            </li>
          );
        })}
      </ul>
      {affected.map((counts) => {
        const texts = [heldBelow(counts), heldBySessions(counts)].filter((text) => text !== null);
        if (texts.length === 0) return null;
        return (
          <Alert
            key={counts.key}
            variant="warning"
            title={`Who else is affected: ${settingOf(counts.key)?.title ?? ''}`}
          >
            {texts.join(' ')}
          </Alert>
        );
      })}
    </div>
  );
}
