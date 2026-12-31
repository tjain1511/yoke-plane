import { PageHeader } from '@yoke/ui';
import type { ComponentType } from 'react';
import { ButtonsSection, FormsSection } from './controls-section.tsx';
import { DisplaySection, FeedbackSection, SessionSection } from './display-section.tsx';
import { NavigationSection, PagesSection, ShellSection } from './navigation-section.tsx';
import { OverlaysSection } from './overlays-section.tsx';
import { TokensSection } from './tokens-section.tsx';

export const GALLERY_SECTIONS: { id: string; title: string; Section: ComponentType }[] = [
  { id: 'tokens', title: 'Tokens', Section: TokensSection },
  { id: 'buttons', title: 'Buttons', Section: ButtonsSection },
  { id: 'forms', title: 'Form controls', Section: FormsSection },
  { id: 'overlays', title: 'Overlays', Section: OverlaysSection },
  { id: 'display', title: 'Display', Section: DisplaySection },
  { id: 'feedback', title: 'Feedback', Section: FeedbackSection },
  { id: 'navigation', title: 'Navigation and data', Section: NavigationSection },
  { id: 'pages', title: 'Pages', Section: PagesSection },
  { id: 'session', title: 'Session', Section: SessionSection },
  { id: 'shell', title: 'App shell', Section: ShellSection },
];

/** Every component in every variant and state. The reference for visual checks. */
export function GalleryPage() {
  return (
    <>
      <PageHeader
        title="Component gallery"
        description="Every component of packages/ui in every variant and state. Switch the theme in the top bar."
      />
      <nav aria-label="Gallery sections" className="mb-section flex flex-wrap gap-x-4 gap-y-2">
        {GALLERY_SECTIONS.map(({ id, title }) => (
          <a
            key={id}
            href={`#${id}`}
            className="rounded-sm text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            {title}
          </a>
        ))}
      </nav>
      <div className="grid gap-section">
        {GALLERY_SECTIONS.map(({ id, title, Section }) => (
          <section
            key={id}
            id={id}
            aria-labelledby={`${id}-heading`}
            className="grid min-w-0 scroll-mt-20 gap-6 border-t border-border pt-6"
          >
            <h2 id={`${id}-heading`} className="text-lg font-semibold">
              {title}
            </h2>
            <Section />
          </section>
        ))}
      </div>
    </>
  );
}
