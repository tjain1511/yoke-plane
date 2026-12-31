import { SkillName, type SkillScope } from '@yoke/contracts';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Field,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@yoke/ui';
import type { ReactNode } from 'react';
import { useProjects } from '../../api/queries.ts';
import { sentence } from '../../lib/format.ts';
import { useOrg } from '../shell/org-context.ts';

/** Who can use a skill or a plugin, which follow the same rules. */
export interface Placement {
  scope: SkillScope;
  projectId: string | undefined;
  onByDefault: boolean;
}

export const placed = ({ scope, projectId, onByDefault }: Placement) => ({
  ...{ scope, onByDefault },
  ...(scope === 'project' && projectId !== undefined && { projectId }),
});

export const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <Card>
    <CardHeader>
      <CardTitle as="h2">{title}</CardTitle>
    </CardHeader>
    <CardContent className="grid gap-5">{children}</CardContent>
  </Card>
);

export const isPlaced = ({ scope, projectId }: Placement) => scope !== 'project' || projectId !== undefined;

interface PlacementCardProps {
  value: Placement;
  /** Whether the person may add one for others. */
  shared: boolean;
  onChange: (value: Placement) => void;
}

export function PlacementCard({ value, shared, onChange }: PlacementCardProps) {
  const { slug } = useOrg();
  const projects = useProjects(slug).data?.items ?? [];
  const { scope, projectId, onByDefault } = value;
  return (
    <Section title="Who can use it">
      <RadioGroup
        aria-label="Who can use it"
        value={scope}
        onValueChange={(next) => {
          onChange({ ...value, scope: next as SkillScope });
        }}
      >
        <RadioGroupItem value="personal" label="Only me" description="Nobody else sees it." />
        <RadioGroupItem
          value="project"
          label="Everyone, in one project"
          disabled={!shared || projects.length === 0}
          description={
            shared ? 'Only sessions of the project can have it.' : 'Only administrators can add one.'
          }
        />
        <RadioGroupItem
          value="organization"
          label="Everyone in the organization"
          disabled={!shared}
          description={
            shared ? 'Members can select it for their sessions.' : 'Only administrators can add one.'
          }
        />
      </RadioGroup>
      {scope === 'project' && (
        <Field label="Project" required>
          <Select
            value={projectId ?? ''}
            onValueChange={(next) => {
              onChange({ ...value, projectId: next });
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder="Choose a project" />
            </SelectTrigger>
            <SelectContent>
              {projects.map(({ id, name }) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
      <Field
        layout="inline"
        label="On by default"
        hint="New sessions have it, unless their owner takes it out."
      >
        <Switch
          checked={onByDefault}
          onCheckedChange={(checked) => {
            onChange({ ...value, onByDefault: checked });
          }}
        />
      </Field>
    </Section>
  );
}

/** What is wrong with a name, or null. */
export function nameProblem(name: string): string | null {
  const parsed = SkillName.safeParse(name);
  if (parsed.success) return null;
  return name === '' ? 'Give it a name.' : sentence(`The name: ${parsed.error.issues[0]?.message ?? ''}`);
}
