import type { SkillView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, Card, CardContent, EmptyState, PageHeader } from '@yoke/ui';
import { BookOpenText, Plus } from 'lucide-react';
import { useProjects } from '../../api/queries.ts';
import { useSkills } from '../../api/skills-queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { EnabledBadge, Facts } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { filesText, originText, SCOPE_NAMES } from './skills.ts';

export function SkillsPage() {
  useDocumentTitle('Skills');
  const { access } = useOrg();
  if (!access.useSkills) return <NoPermission need="the member role to use skills" />;
  return <Skills />;
}

function Skills() {
  const { slug } = useOrg();
  const skills = useSkills(slug);
  const projects = useProjects(slug);
  const add = (
    <Button asChild>
      <Link to="/o/$orgSlug/settings/skills/new" params={{ orgSlug: slug }}>
        <Plus aria-hidden />
        Add skill
      </Link>
    </Button>
  );
  return (
    <>
      <PageHeader
        title="Skills"
        description="Instructions that an agent opens when a task needs them. They work the same in every harness."
        actions={add}
      />
      <Loaded query={skills} failure="The skills could not be loaded">
        {({ items }) =>
          items.length === 0 ? (
            <EmptyState
              headingAs="h2"
              icon={BookOpenText}
              title="No skill yet"
              description="A skill tells agents how something is done here, for example how a change is reviewed."
              action={add}
            />
          ) : (
            <ul aria-label="Skills" className="grid gap-4">
              {items.map((skill) => (
                <SkillRow
                  key={skill.id}
                  skill={skill}
                  project={projects.data?.items.find(({ id }) => id === skill.projectId)?.name}
                />
              ))}
            </ul>
          )
        }
      </Loaded>
    </>
  );
}

function SkillRow({ skill, project }: { skill: SkillView; project: string | undefined }) {
  const { slug } = useOrg();
  const { id, name, description, scope, status, onByDefault, version, origin, fileCount } = skill;
  return (
    <li>
      <Card className="relative transition-colors hover:bg-muted/50">
        <CardContent className="grid gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="min-w-0 font-mono text-base font-semibold">
              <Link
                to="/o/$orgSlug/settings/skills/$skillId"
                params={{ orgSlug: slug, skillId: id }}
                // The whole card is the target; the link itself stays the only control in it.
                className="rounded-sm wrap-anywhere after:absolute after:inset-0"
              >
                {name}
              </Link>
            </h2>
            <span className="flex flex-wrap gap-2 sm:ml-auto">
              {onByDefault && <Badge variant="info">On by default</Badge>}
              <Badge variant="outline">
                {SCOPE_NAMES[scope]}
                {project !== undefined && `: ${project}`}
              </Badge>
              <EnabledBadge disabled={status === 'disabled'} />
            </span>
          </div>
          <p className="text-sm wrap-anywhere">{description}</p>
          <Facts
            wide
            label={`About ${name}`}
            facts={[
              { name: 'Source', value: originText(origin) },
              { name: 'Version', value: `${String(version)}, ${filesText(fileCount).toLowerCase()}` },
            ]}
          />
        </CardContent>
      </Card>
    </li>
  );
}
