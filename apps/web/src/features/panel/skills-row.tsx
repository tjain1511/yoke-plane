import type { Session, SessionSkillView } from '@yoke/contracts';
import { Link } from '@tanstack/react-router';
import { Alert, LoadingRows } from '@yoke/ui';
import { GraduationCap } from 'lucide-react';
import { errorMessage } from '../../api/api-error.ts';
import { usePutSessionSkills, useSessionSkills, useSkills } from '../../api/skills-queries.ts';
import type { SessionAccess } from '../../lib/access.ts';
import { useOrg } from '../shell/org-context.ts';
import { type SkillChoice, SkillChoices } from '../skills/skill-choices.tsx';
import { fitsProject, SCOPE_NAMES } from '../skills/skills.ts';
import { ExpandableRow, namesOf, type RowState } from './panel-row.tsx';

interface SkillsRowProps extends RowState {
  org: string;
  session: Session;
  access: SessionAccess;
}

/** What the agent of this session knows how to do, and for its owner a way to change that. */
export function SkillsRow({ org, session, access, ...row }: SkillsRowProps) {
  const skills = useSessionSkills(org, session.id);
  const canChange = access === 'write' && session.status === 'open';
  const granted = skills.data?.items;
  // One that has nothing is only there while somebody adds something.
  if (!row.open && !skills.isError && !granted?.length) return null;
  const problem =
    !granted && skills.isError
      ? 'They could not be loaded'
      : granted?.some(({ status }) => status === 'disabled')
        ? 'Not all of them can be used'
        : null;
  return (
    <ExpandableRow
      {...row}
      icon={GraduationCap}
      label="Skills"
      summary={granted ? namesOf(granted.map(({ name }) => name)) : skills.isError ? 'Not loaded' : ''}
      count={granted?.length ?? 0}
      problem={problem}
    >
      {skills.isError && !granted ? (
        <Alert variant="destructive" title="The skills could not be loaded">
          {errorMessage(skills.error)}
        </Alert>
      ) : !granted ? (
        <Loading />
      ) : canChange ? (
        <Change org={org} session={session} granted={granted} />
      ) : (
        <Granted granted={granted} />
      )}
    </ExpandableRow>
  );
}

const Loading = () => <LoadingRows label="Loading the skills" rows={2} />;

const Granted = ({ granted }: { granted: SessionSkillView[] }) => (
  <>
    <ul aria-label="Skills" className="grid gap-3">
      {granted.map(({ id, name, description, scope, status }) => (
        <li key={id} className="grid gap-0.5">
          <span className="font-mono font-medium wrap-anywhere">{name}</span>
          <span className="line-clamp-2 text-xs text-muted-foreground wrap-anywhere">
            {SCOPE_NAMES[scope]}
            {status === 'disabled' ? ', disabled' : ''}. {description}
          </span>
        </li>
      ))}
    </ul>
    <p className="text-xs text-muted-foreground">Only the owner of an open session can change them.</p>
  </>
);

const choiceOf = ({ status, ...skill }: Omit<SkillChoice, 'disabled'> & { status: string }): SkillChoice => ({
  ...skill,
  disabled: status === 'disabled',
});

function Change({ org, session, granted }: { org: string; session: Session; granted: SessionSkillView[] }) {
  const catalogue = useSkills(org);
  const { slug } = useOrg();
  const put = usePutSessionSkills(org, session.id);
  if (catalogue.isPending) return <Loading />;
  const known = (catalogue.data?.items ?? []).filter((skill) => fitsProject(skill, session.projectId));
  const choices = [
    ...known,
    // The catalogue may not have loaded. What the session has can be taken away all the same.
    ...granted.filter(({ id }) => !known.some((skill) => skill.id === id)),
  ].map(choiceOf);
  return (
    <>
      {catalogue.isError && !catalogue.data && (
        <Alert variant="destructive" title="Other skills could not be loaded">
          {errorMessage(catalogue.error)}
        </Alert>
      )}
      {choices.length === 0 ? (
        <p>
          There are no skills yet.{' '}
          <Link
            to="/o/$orgSlug/settings/skills"
            params={{ orgSlug: slug }}
            className="rounded-sm underline underline-offset-4"
          >
            Open skills
          </Link>
        </p>
      ) : (
        <SkillChoices
          choices={choices}
          selected={granted.map(({ id }) => id)}
          busy={put.isPending}
          onChange={(selected) => {
            put.mutate(selected);
          }}
        />
      )}
      {put.isError && (
        <Alert variant="destructive" title="The skills were not changed">
          {errorMessage(put.error)}
        </Alert>
      )}
      {choices.length > 0 && (
        <p className="text-xs text-muted-foreground">A change applies from the next turn on.</p>
      )}
    </>
  );
}
