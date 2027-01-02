import type { Project, SettingScope, SettingView } from '@yoke/contracts';
import { useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import {
  Alert,
  Button,
  Field,
  List,
  PageHeader,
  Section,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@yoke/ui';
import { Gauge, Lock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SettingsPlace } from '../../api/governance.ts';
import { useSettings } from '../../api/governance-queries.ts';
import { useHarnessModels, useProjects, useProviderProfiles } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { providerAbout } from '../providers/provider-about.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { useOrg } from '../shell/org-context.ts';
import { PageSkeleton } from '../shell/page-skeleton.tsx';
import { ChangeSettingDialog } from './change-setting-dialog.tsx';
import type { RulesSearch } from './governance-search.ts';
import {
  formatCap,
  formatValue,
  groupSettings,
  listScopes,
  type Names,
  scopesBelow,
  whose,
  whyFixed,
} from './setting-text.ts';
import { SettingsHistory } from './settings-history.tsx';

const ROUTE = '/o/$orgSlug/settings/rules';

const placeOf = ({ scope, project }: RulesSearch): SettingsPlace => {
  if (scope === 'project') {
    return project === undefined ? { scope: 'organization' } : { scope, projectId: project };
  }
  return { scope: scope ?? 'organization' };
};

const ABOUT: Record<SettingsPlace['scope'], string> = {
  platform: 'Applies to every organization on this platform.',
  organization:
    'Applies to everybody in this organization. Projects and users can differ, unless it is locked.',
  project: 'Applies to the sessions of this project, and wins over what the organization says.',
  user: 'Applies to the sessions that you start, and wins over what the project or the organization says.',
};

export function RulesPage() {
  useDocumentTitle('Rules and limits');
  const { slug, me, access } = useOrg();
  const search = useSearch({ from: ROUTE });
  const navigate = useNavigate({ from: ROUTE });
  const profiles = useProviderProfiles(slug);
  const projects = useProjects(slug);
  const models = useHarnessModels(slug);
  const place = placeOf(search);
  const canChange = {
    platform: me.platformAdmin === true,
    organization: access.manageSettings,
    project: access.manageSettings,
    user: access.changeOwnSettings,
  }[place.scope];
  const names: Names = {
    profiles: new Map((profiles.data?.items ?? []).map(({ id, name }) => [id, name])),
    aboutProfiles: new Map(
      (profiles.data?.items ?? []).map((profile) => [profile.id, providerAbout(profile)]),
    ),
    models: new Map(
      (models.data?.items ?? []).map(({ harness, models: listed }) => [
        harness,
        new Map(listed.map(({ id, label }) => [id, label])),
      ]),
    ),
  };
  return (
    <>
      <PageHeader
        title="Rules and limits"
        description="What sessions may do and how long they last. Each setting shows where its value comes from."
      />
      <div className="grid grid-cols-1 gap-6">
        <ScopePicker place={place} projects={projects.data?.items ?? []} />
        {!canChange && (
          <Alert title="You can read these settings, not change them">
            {place.scope === 'user'
              ? 'Your role only allows reading.'
              : place.scope === 'platform'
                ? 'Only administrators of the platform can change them.'
                : 'Only administrators and owners of the organization can change them.'}
          </Alert>
        )}
        <Tabs
          value={search.view ?? 'settings'}
          onValueChange={(view) => {
            void navigate({
              search: ({ scope, project }) => ({
                scope,
                project,
                view: view === 'history' ? view : undefined,
              }),
              replace: true,
            });
          }}
        >
          <TabsList aria-label="Rules and limits">
            <TabsTrigger value="settings">Settings</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>
          {/* The names would only be ids until they are here. */}
          {profiles.isPending || models.isPending ? (
            <PageSkeleton />
          ) : (
            // Another place is another page: no dialog and no page of the history carries over.
            <Rules key={JSON.stringify(place)} place={place} names={names} canChange={canChange} />
          )}
        </Tabs>
      </div>
    </>
  );
}

function Rules({ place, names, canChange }: { place: SettingsPlace; names: Names; canChange: boolean }) {
  const { slug } = useOrg();
  const settings = useSettings(slug, place);
  return (
    <Loaded query={settings} failure="The settings could not be loaded">
      {(view) => (
        <>
          <TabsContent value="settings">
            <SettingGroups place={place} names={names} settings={view.settings} canChange={canChange} />
          </TabsContent>
          <TabsContent value="history">
            <SettingsHistory place={place} names={names} settings={view.settings} canChange={canChange} />
          </TabsContent>
        </>
      )}
    </Loaded>
  );
}

function ScopePicker({ place, projects }: { place: SettingsPlace; projects: Project[] }) {
  const { me, organization } = useOrg();
  const navigate = useNavigate({ from: ROUTE });
  // A project's id is the value, so that one list holds every place.
  const value = place.scope === 'project' ? place.projectId : place.scope;
  const known = place.scope !== 'project' || projects.some(({ id }) => id === value);
  return (
    <Field label="Settings of" hint={ABOUT[place.scope]} className="max-w-md">
      <Select
        value={value}
        onValueChange={(next) => {
          const scope = next === 'organization' ? undefined : next;
          const search: RulesSearch =
            scope === undefined || scope === 'user' || scope === 'platform'
              ? { scope }
              : { scope: 'project', project: scope };
          void navigate({ search: ({ view }) => ({ ...search, view }) });
        }}
      >
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="organization">{organization.name} (organization)</SelectItem>
          {projects.map(({ id, name }) => (
            <SelectItem key={id} value={id}>
              {name} (project)
            </SelectItem>
          ))}
          {!known && <SelectItem value={value}>Project</SelectItem>}
          <SelectItem value="user">You</SelectItem>
          {(me.platformAdmin === true || place.scope === 'platform') && (
            <SelectItem value="platform">Platform</SelectItem>
          )}
        </SelectContent>
      </Select>
    </Field>
  );
}

interface GroupsProps {
  place: SettingsPlace;
  names: Names;
  settings: SettingView[];
  canChange: boolean;
}

function SettingGroups({ place, names, settings, canChange }: GroupsProps) {
  const [changing, setChanging] = useState<SettingView | null>(null);
  const { scope } = place;
  const here = settings.filter(({ scopes }) => scopes.includes(scope));
  const elsewhere = settings.filter(({ scopes }) => !scopes.includes(scope));
  return (
    <div className="grid grid-cols-1 gap-8">
      {groupSettings(here).map((group) => (
        <SettingCard key={group.title} title={group.title}>
          {group.settings.map((setting) => (
            <SettingRow
              key={setting.key}
              setting={setting}
              scope={scope}
              names={names}
              canChange={canChange}
              onChange={() => {
                setChanging(setting);
              }}
            />
          ))}
        </SettingCard>
      ))}
      {elsewhere.length > 0 && (
        <SettingCard title="Decided elsewhere">
          {elsewhere.map((setting) => (
            <SettingRow
              key={setting.key}
              setting={setting}
              scope={scope}
              names={names}
              canChange={canChange}
            />
          ))}
        </SettingCard>
      )}
      {changing && (
        <ChangeSettingDialog
          setting={changing}
          place={place}
          names={names}
          onClose={() => {
            setChanging(null);
          }}
        />
      )}
    </div>
  );
}

function SettingCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Section title={title}>
      <List label={title}>{children}</List>
    </Section>
  );
}

function sourceText({ effective, own }: SettingView, scope: SettingScope): string {
  if (effective.source !== scope) return `From ${whose(effective.source)}`;
  // The platform is the source of the defaults too.
  return own?.value === undefined ? 'Built-in default' : 'Set here';
}

/** What the lock and the caps of this scope and the ones above mean here. */
function boundTexts(setting: SettingView, scope: SettingScope, names: Names): string[] {
  const { own, effective, inherited, narrows } = setting;
  const below = listScopes(scopesBelow(setting, scope));
  const texts: string[] = [];
  if (effective.capped && own?.value !== undefined && inherited.cappedBy) {
    const wanted = formatValue(setting, own.value, names);
    texts.push(`${wanted} was set here, but ${whose(inherited.cappedBy)} allows less.`);
  }
  if (scope !== 'platform' && inherited.cap !== undefined && inherited.cappedBy) {
    const allowed = formatCap(setting, inherited.cap, names);
    texts.push(`${narrows ? 'Allowed' : 'Limited'} by ${whose(inherited.cappedBy)}: ${allowed}.`);
  }
  if (own?.locked) texts.push(`Locked here for ${below}.`);
  if (own?.cap !== undefined) texts.push(`Limit for ${below}: ${formatCap(setting, own.cap, names)}.`);
  return texts;
}

interface RowProps {
  setting: SettingView;
  scope: SettingScope;
  names: Names;
  canChange: boolean;
  onChange?: () => void;
}

function SettingRow({ setting, scope, names, canChange, onChange }: RowProps) {
  const { title, description, effective, editable } = setting;
  const row = useRef<HTMLLIElement>(null);
  const wanted = useLocation({ select: ({ hash }) => hash === setting.key });
  useEffect(() => {
    if (!wanted) return;
    row.current?.scrollIntoView({ block: 'center' });
    row.current?.focus({ preventScroll: true });
  }, [wanted]);
  const fixed = whyFixed(setting, scope);
  const locked = setting.inherited.lockedBy !== undefined || setting.own?.locked === true;
  return (
    <li
      ref={row}
      id={setting.key}
      aria-label={title}
      // Focused when a search in the settings led to it.
      tabIndex={-1}
      className="grid scroll-mt-20 grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-3 px-5 py-4 -outline-offset-2 target:bg-accent/50 focus:bg-accent/50 max-sm:px-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_5.5rem] lg:items-start"
    >
      <div className="grid gap-1 max-lg:col-span-full">
        <h3 className="text-sm font-medium">{title}</h3>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="grid gap-1 text-sm">
        <span className="font-medium wrap-anywhere">{formatValue(setting, effective.value, names)}</span>
        <span className="text-xs text-muted-foreground">{sourceText(setting, scope)}</span>
        {boundTexts(setting, scope, names).map((text) => (
          <span key={text} className="flex items-start gap-1.5 text-xs text-muted-foreground">
            {text.startsWith('Locked') ? (
              <Lock aria-hidden className="mt-px size-3 shrink-0" />
            ) : (
              <Gauge aria-hidden className="mt-px size-3 shrink-0" />
            )}
            {text}
          </span>
        ))}
        {fixed && (
          <span className="flex items-start gap-1.5 text-xs text-muted-foreground">
            {locked && <Lock aria-hidden className="mt-px size-3 shrink-0" />}
            {fixed}
          </span>
        )}
      </div>
      {onChange && canChange && editable && !fixed && (
        <div className="justify-self-end">
          <Button variant="outline" size="sm" aria-label={`Change ${title}`} onClick={onChange}>
            Change
          </Button>
        </div>
      )}
    </li>
  );
}
