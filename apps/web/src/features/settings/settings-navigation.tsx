import { Link, useNavigate } from '@tanstack/react-router';
import { SettingsNav, SettingsNavGroup, SettingsNavItem, SettingsSearch } from '@yoke/ui';
import { SlidersHorizontal } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useSettings } from '../../api/governance-queries.ts';
import { useOrg } from '../shell/org-context.ts';
import { matchesWords, SETTINGS, settingsGroups, settingsPages } from './settings-pages.ts';

const RULES = '/o/$orgSlug/settings/rules';
/** More would hide the pages below them on a phone. */
const MOST_RULES = 8;

/** The groups of pages, and a field that finds a page or a single rule by its name. */
export function SettingsNavigation({ variant }: { variant: 'list' | 'tiles' }) {
  const { slug, access } = useOrg();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [searched, setSearched] = useState(false);
  const words = text.trim();
  const params = { orgSlug: slug };

  // Only read for somebody who searches. Without it the pages are still found.
  const settings = useSettings(slug, { scope: 'organization' }, { enabled: searched });
  const pages = settingsPages(access).filter(({ label, description, ...page }) =>
    matchesWords(words, label, description, 'keywords' in page ? page.keywords : undefined),
  );
  const rules = (settings.data?.settings ?? [])
    .filter(({ title, key }) => matchesWords(words, title, key))
    .slice(0, MOST_RULES);

  const search = (
    <SettingsSearch
      label="Find a setting"
      value={text}
      onChange={setText}
      onFocus={() => {
        setSearched(true);
      }}
      onEnter={() => {
        const [page] = pages;
        const [rule] = rules;
        if (words === '' || (!page && !rule)) return;
        setText('');
        if (page) void navigate({ to: page.to, params });
        else if (rule) void navigate({ to: RULES, params, hash: rule.key });
      }}
    />
  );
  const leave = () => {
    setText('');
  };

  let content: ReactNode;
  if (words === '') {
    content = (
      <>
        {variant === 'list' && (
          <SettingsNavGroup>
            <SettingsNavItem icon={SETTINGS.icon}>
              <Link to={SETTINGS.to} params={params} activeOptions={{ exact: true, includeSearch: false }}>
                {SETTINGS.label}
              </Link>
            </SettingsNavItem>
          </SettingsNavGroup>
        )}
        {settingsGroups(access).map((group) => (
          <SettingsNavGroup key={group.title} title={group.title}>
            {group.pages.map(({ to, label, description, icon }) => (
              <SettingsNavItem key={to} icon={icon} description={description}>
                <Link to={to} params={params} activeOptions={{ includeSearch: false }}>
                  {label}
                </Link>
              </SettingsNavItem>
            ))}
          </SettingsNavGroup>
        ))}
      </>
    );
  } else {
    const found = pages.length + rules.length;
    content = (
      <>
        <p role="status" className={found === 0 ? 'px-2.5 text-sm text-muted-foreground' : 'sr-only'}>
          {found === 0
            ? settings.isFetching
              ? 'Searching…'
              : 'No setting has this name.'
            : `${String(found)} found`}
        </p>
        {pages.length > 0 && (
          <SettingsNavGroup title="Pages">
            {pages.map(({ to, label, description, icon }) => (
              <SettingsNavItem key={to} icon={icon} description={description}>
                <Link to={to} params={params} activeOptions={{ includeSearch: false }} onClick={leave}>
                  {label}
                </Link>
              </SettingsNavItem>
            ))}
          </SettingsNavGroup>
        )}
        {rules.length > 0 && (
          <SettingsNavGroup title="Rules and limits">
            {rules.map(({ key, title }) => (
              <SettingsNavItem key={key} icon={SlidersHorizontal}>
                {/* It leads to one line of a page, and is current only there. */}
                <Link
                  to={RULES}
                  params={params}
                  hash={key}
                  activeOptions={{ includeHash: true }}
                  onClick={leave}
                >
                  {title}
                </Link>
              </SettingsNavItem>
            ))}
          </SettingsNavGroup>
        )}
      </>
    );
  }
  return (
    <SettingsNav label="Settings" search={search} variant={variant}>
      {content}
    </SettingsNav>
  );
}
