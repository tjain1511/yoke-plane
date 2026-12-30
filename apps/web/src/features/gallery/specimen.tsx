import type { ReactNode } from 'react';

export interface SpecimenProps {
  title: string;
  /** `h2` where no section heading is above it. */
  as?: 'h2' | 'h3';
  children: ReactNode;
}

export function Specimen({ title, as: Heading = 'h3', children }: SpecimenProps) {
  return (
    <div className="grid min-w-0 content-start gap-3">
      <Heading className="text-xs font-medium text-muted-foreground">{title}</Heading>
      {children}
    </div>
  );
}

export function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-3">{children}</div>;
}

export function Columns({ children }: { children: ReactNode }) {
  return <div className="grid gap-8 lg:grid-cols-2">{children}</div>;
}
