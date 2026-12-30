import { Card, CardContent, Stepper } from '@yoke/ui';
import { type ReactNode, useEffect, useRef } from 'react';

export interface StepProps {
  steps: readonly string[];
  /** Index of this step. Past the end when all are done. */
  index: number;
  title: string;
  children: ReactNode;
}

/** One step of a flow that adds something. */
export function Step({ steps, index, title, children }: StepProps) {
  return (
    <div className="grid gap-6">
      <Stepper label="Steps" steps={steps} current={index} />
      <Card>
        <CardContent className="grid grid-cols-1 gap-5">
          <StepHeading key={index} takesFocus={index > 0}>
            {title}
          </StepHeading>
          {children}
        </CardContent>
      </Card>
    </div>
  );
}

/** Each step replaces the one before, so the focus moves along with it. */
function StepHeading({ takesFocus, children }: { takesFocus: boolean; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (takesFocus) heading.current?.focus();
  }, [takesFocus]);
  return (
    <h2 ref={heading} tabIndex={-1} className="text-base font-semibold outline-none">
      {children}
    </h2>
  );
}
