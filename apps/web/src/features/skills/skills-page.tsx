import type { SkillView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Badge, Button, EmptyState, List, ListRow, PageHeader } from '@yoke/ui';
import { BookOpenText, Plus } from 'lucide-react';
import { useProjects } from '../../api/queries.ts';
import { useSkills } from '../../api/skills-queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { EnabledBadge } from '../settings/provider-status.tsx';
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
        action={skills.data?.items.length === 0 ? undefined : add}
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
            <List label="Skills">
              {items.map((skill) => (
                <SkillRow
                  key={skill.id}
                  skill={skill}
                  project={projects.data?.items.find(({ id }) => id === skill.projectId)?.name}
                />
              ))}
            </List>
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
    <ListRow
      linked
      title={
        <Link to="/o/$orgSlug/settings/skills/$skillId" params={{ orgSlug: slug, skillId: id }}>
          <span className="font-mono">{name}</span>
        </Link>
      }
      status={
        <>
          <Badge variant="outline">
            {SCOPE_NAMES[scope]}
            {project !== undefined && `: ${project}`}
          </Badge>
          <EnabledBadge disabled={status === 'disabled'} />
          {onByDefault && <Badge variant="info">On by default</Badge>}
        </>
      }
      description={description}
      meta={[originText(origin), `Version ${String(version)}`, filesText(fileCount)]}
    />
  );
}
