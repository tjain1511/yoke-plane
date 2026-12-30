import { BrandLogo, BrandSpinner, ThemeToggle } from '@yoke/ui';
import type { ReactNode } from 'react';
import { DemoBadge } from './account-actions.tsx';

export interface FullPageProps {
  /** On the right of the header; without it, what anybody can use. */
  actions?: ReactNode;
  children: ReactNode;
}

/** A page outside of an organization: the logo above, one thing in the middle. */
export function FullPage({ actions, children }: FullPageProps) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-[calc(--spacing(14)+env(safe-area-inset-top))] shrink-0 items-center justify-between px-gutter pt-safe-top">
        <BrandLogo />
        <div className="flex items-center gap-1">
          {actions ?? (
            <>
              <DemoBadge />
              <ThemeToggle />
            </>
          )}
        </div>
      </header>
      <main className="pages flex flex-1 items-center justify-center px-gutter pt-6 pb-[calc(--spacing(20)+env(safe-area-inset-bottom))]">
        {children}
      </main>
    </div>
  );
}

/** Looks exactly like what index.html shows before the app has loaded, and takes its place. */
export function LoadingPage({ label }: { label: string }) {
  return (
    <main className="flex min-h-dvh items-center justify-center">
      <BrandSpinner label={label} />
    </main>
  );
}
