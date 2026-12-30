import { BookOpenText } from 'lucide-react';

/** Where the agent opened a skill. What it does with it follows in the conversation. */
export const SkillNote = ({ skill }: { skill: string }) => (
  <p className="arrive flex items-start gap-2 text-sm text-muted-foreground">
    <BookOpenText aria-hidden className="mt-0.5 size-4 shrink-0" />
    <span className="min-w-0 wrap-anywhere">
      Used the skill <span className="font-mono text-xs text-foreground">{skill}</span>
    </span>
  </p>
);
