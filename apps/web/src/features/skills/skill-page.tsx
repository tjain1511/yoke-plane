import type { SkillContent, SkillDetail, SkillFile, SkillVersionView } from '@yoke/contracts';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import {
  Alert,
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CodeBlock,
  CollapsibleCard,
  EmptyState,
  Field,
  PageHeader,
  RelativeTime,
  Switch,
  toast,
} from '@yoke/ui';
import { BookOpenText, RotateCw } from 'lucide-react';
import { useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import {
  usePutSkillContent,
  useRefreshSkill,
  useRemoveSkill,
  useRestoreSkillVersion,
  useSkill,
  useSkillVersions,
  useUpdateSkill,
} from '../../api/skills-queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { ConfirmDialog } from '../settings/confirm-dialog.tsx';
import { EnabledBadge, Facts } from '../settings/provider-status.tsx';
import { Loaded } from '../shell/loaded.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { type ContentProblems, InstructionsView, SkillEditor } from './skill-editor.tsx';
import { checkContent, problemsOf, reasonOf } from './skill-problems.ts';
import { bytesOf, filesText, originText, SCOPE_NAMES, sizeText, textOf } from './skills.ts';

export function SkillPage() {
  useDocumentTitle('Skill');
  const { slug, access } = useOrg();
  if (!access.useSkills) return <NoPermission need="the member role to use skills" />;
  return <FindSkill org={slug} />;
}

function FindSkill({ org }: { org: string }) {
  const { skillId } = useParams({ from: '/o/$orgSlug/settings/skills/$skillId' });
  const skill = useSkill(org, skillId);
  if (hasCode(skill.error, 'not_found') || hasCode(skill.error, 'validation_failed')) {
    return (
      <EmptyState
        headingAs="h1"
        icon={BookOpenText}
        title="Skill not found"
        description="It may have been deleted, or it belongs to someone else."
        action={
          <Button asChild variant="outline">
            <Link to="/o/$orgSlug/settings/skills" params={{ orgSlug: org }}>
              All skills
            </Link>
          </Button>
        }
      />
    );
  }
  return (
    <Loaded query={skill} failure="The skill could not be loaded" headingAs="h1">
      {(data) => <Skill skill={data} />}
    </Loaded>
  );
}

const WHO: Record<SkillDetail['scope'], string> = {
  organization: 'Every member can use this skill.',
  project: 'Every member can use this skill in sessions of its project.',
  personal: 'Only you can use this skill.',
};

function Skill({ skill }: { skill: SkillDetail }) {
  const { slug } = useOrg();
  const update = useUpdateSkill(slug, skill.id);
  const [open, setOpen] = useState<'disable' | 'delete' | null>(null);
  const [editing, setEditing] = useState(false);
  const { name, scope, status, manageable, onByDefault } = skill;
  const disabled = status === 'disabled';
  const close = () => {
    setOpen(null);
  };
  const failed = (title: string) => (error: unknown) => {
    toast({ variant: 'destructive', title, description: errorMessage(error) });
  };
  return (
    <>
      <Breadcrumb className="mb-3">
        <BreadcrumbItem>
          <Link to="/o/$orgSlug/settings/skills" params={{ orgSlug: slug }}>
            Skills
          </Link>
        </BreadcrumbItem>
        <BreadcrumbItem current>{name}</BreadcrumbItem>
      </Breadcrumb>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3 wrap-anywhere">
            {name}
            <Badge variant="outline">{SCOPE_NAMES[scope]}</Badge>
            <EnabledBadge disabled={disabled} />
          </span>
        }
        description={`${WHO[scope]}${manageable ? '' : ' Administrators manage it.'}`}
        actions={
          manageable && (
            <>
              <Button
                variant="outline"
                loading={update.isPending && update.variables.status === 'active'}
                onClick={() => {
                  if (disabled)
                    update.mutate({ status: 'active' }, { onError: failed('The skill was not enabled') });
                  else setOpen('disable');
                }}
              >
                {disabled ? 'Enable' : 'Disable'}
              </Button>
              <Button
                variant="outline"
                className="text-destructive"
                onClick={() => {
                  setOpen('delete');
                }}
              >
                Delete
              </Button>
            </>
          )
        }
      />
      <div className="grid grid-cols-1 gap-6">
        {disabled && (
          <Alert title="No agent gets this skill while it is disabled">
            Sessions keep it, and have it again as soon as it is enabled.
          </Alert>
        )}
        <Card>
          <CardHeader>
            <CardTitle as="h2">About</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <About skill={skill} />
            {manageable && (
              <Field
                layout="inline"
                label="On by default"
                hint="New sessions have it, unless their owner takes it out."
              >
                <Switch
                  checked={onByDefault}
                  onCheckedChange={(checked) => {
                    update.mutate({ onByDefault: checked }, { onError: failed('The skill was not changed') });
                  }}
                />
              </Field>
            )}
          </CardContent>
        </Card>
        {editing ? (
          <EditCard
            skill={skill}
            onDone={() => {
              setEditing(false);
            }}
          />
        ) : (
          <ContentCard
            skill={skill}
            onEdit={() => {
              setEditing(true);
            }}
          />
        )}
        <VersionsCard skill={skill} />
      </div>
      {open === 'disable' && (
        <ConfirmDialog
          title={`Disable ${name}?`}
          action="Disable"
          isPending={update.isPending}
          error={update.error}
          onClose={close}
          onConfirm={() => {
            update.mutate({ status: 'disabled' }, { onSuccess: close });
          }}
        >
          Sessions that have it lose it from their next turn on, and new sessions cannot choose it. You can
          enable it again at any time.
        </ConfirmDialog>
      )}
      {open === 'delete' && <DeleteDialog skill={skill} onClose={close} />}
    </>
  );
}

function About({ skill }: { skill: SkillDetail }) {
  const { slug } = useOrg();
  const refresh = useRefreshSkill(slug, skill.id);
  const { origin, version, whenToUse, description, updatedAt, manageable } = skill;
  const fromGit = origin.kind === 'git';
  return (
    <>
      <Facts
        label="About"
        facts={[
          { name: 'Description', value: description },
          ...(whenToUse === '' ? [] : [{ name: 'When to use it', value: whenToUse }]),
          {
            name: 'Source',
            value: fromGit ? (
              <a
                href={origin.url}
                target="_blank"
                rel="noreferrer noopener"
                className="rounded-sm underline underline-offset-4"
              >
                {originText(origin)}
              </a>
            ) : (
              originText(origin)
            ),
          },
          {
            name: 'Version',
            value: (
              <>
                {version}, <RelativeTime value={updatedAt} />
              </>
            ),
          },
        ]}
      />
      {fromGit && manageable && (
        <div className="grid justify-items-start gap-3">
          <Button
            size="sm"
            variant="outline"
            loading={refresh.isPending}
            onClick={() => {
              refresh.mutate(undefined, {
                onSuccess: (next) => {
                  toast({
                    variant: 'success',
                    title:
                      next.version === version
                        ? 'The repository has nothing newer'
                        : `Version ${String(next.version)} was read from the repository`,
                  });
                },
              });
            }}
          >
            {!refresh.isPending && <RotateCw aria-hidden />}
            Read the repository again
          </Button>
          {refresh.isError && (
            <Alert variant="destructive" title="The repository was not read">
              {reasonOf(refresh.error)}
            </Alert>
          )}
        </div>
      )}
    </>
  );
}

function ContentCard({ skill, onEdit }: { skill: SkillDetail; onEdit: () => void }) {
  const { content, fileCount, manageable } = skill;
  return (
    <Card>
      <CardHeader className="flex items-center justify-between gap-3">
        <CardTitle as="h2">Instructions</CardTitle>
        {manageable && (
          <Button size="sm" variant="outline" onClick={onEdit}>
            Edit
          </Button>
        )}
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        <InstructionsView text={content.instructions} />
        {fileCount > 0 && (
          <ul aria-label="Files" className="grid min-w-0 gap-2">
            {content.files.map((file) => (
              <li key={file.path}>
                <FileView file={file} />
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function FileView({ file }: { file: SkillFile }) {
  const text = textOf(file);
  return (
    <CollapsibleCard
      summary={
        <>
          <span className="min-w-0 truncate font-mono text-xs">{file.path}</span>
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">
            {file.executable && 'Can be run · '}
            {sizeText(bytesOf(file).length)}
          </span>
        </>
      }
    >
      {text === null ? (
        <p className="text-muted-foreground">This file is not a text.</p>
      ) : (
        <CodeBlock title={file.path} code={text} className="max-h-96" />
      )}
    </CollapsibleCard>
  );
}

function EditCard({ skill, onDone }: { skill: SkillDetail; onDone: () => void }) {
  const { slug } = useOrg();
  // As they were when the person began, so that a change of somebody else is noticed.
  const [{ basedOn, name }] = useState({ basedOn: skill.version, name: skill.name });
  const [value, setValue] = useState<SkillContent>(skill.content);
  const [problems, setProblems] = useState<ContentProblems>({});
  const put = usePutSkillContent(slug, skill.id);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Edit</CardTitle>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          aria-label={`Edit ${name}`}
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (put.isPending) return;
            const checked = checkContent(value);
            setProblems(checked.ok ? {} : checked.problems);
            if (!checked.ok) return;
            put.mutate(
              { basedOn, content: checked.content },
              {
                onSuccess: ({ version }) => {
                  toast({ variant: 'success', title: `Saved as version ${String(version)}` });
                  onDone();
                },
                onError: (error) => {
                  setProblems(problemsOf(error) ?? {});
                },
              },
            );
          }}
        >
          <SkillEditor
            value={value}
            problems={problems}
            onChange={(change) => {
              setValue((current) => ({ ...current, ...change }));
              setProblems({});
            }}
          />
          {put.isError && problemsOf(put.error) === null && (
            <Alert variant="destructive" title="The skill was not saved">
              {reasonOf(put.error)}
            </Alert>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={onDone}>
              Cancel
            </Button>
            <Button type="submit" loading={put.isPending}>
              Save as a new version
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function VersionsCard({ skill }: { skill: SkillDetail }) {
  const { slug } = useOrg();
  const versions = useSkillVersions(slug, skill.id);
  const restore = useRestoreSkillVersion(slug, skill.id);
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">Versions</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <p className="text-sm text-muted-foreground">Sessions use the newest one from their next turn on.</p>
        <Loaded query={versions} failure="The versions could not be loaded" headingAs="h3">
          {({ items }) => (
            <ul aria-label="Versions" className="grid gap-3">
              {items.map((item) => (
                <Version
                  key={item.version}
                  item={item}
                  current={item.version === skill.version}
                  restoring={restore.isPending && restore.variables.version === item.version}
                  onRestore={
                    skill.manageable
                      ? () => {
                          if (restore.isPending) return;
                          restore.mutate({ version: item.version, basedOn: skill.version });
                        }
                      : undefined
                  }
                />
              ))}
            </ul>
          )}
        </Loaded>
        {restore.isError && (
          <Alert variant="destructive" title="The version was not restored">
            {reasonOf(restore.error)}
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

function Version({
  item: { version, origin, fileCount, bytes, createdBy, createdAt },
  current,
  restoring,
  onRestore,
}: {
  item: SkillVersionView;
  current: boolean;
  restoring: boolean;
  onRestore: (() => void) | undefined;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="font-medium">Version {version}</span>
      {current && <Badge variant="success">In use</Badge>}
      <span className="min-w-0 flex-1 text-xs text-muted-foreground wrap-anywhere">
        {originText(origin)}, {filesText(fileCount).toLowerCase()}, {sizeText(bytes)}
        {createdBy && `, by ${createdBy.displayName}`}, <RelativeTime value={createdAt} />
      </span>
      {!current && onRestore && (
        <Button
          size="sm"
          variant="outline"
          loading={restoring}
          aria-label={`Restore version ${String(version)}`}
          onClick={onRestore}
        >
          Restore
        </Button>
      )}
    </li>
  );
}

function DeleteDialog({ skill: { id, name }, onClose }: { skill: SkillDetail; onClose: () => void }) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const remove = useRemoveSkill(slug, id);
  return (
    <ConfirmDialog
      title={`Delete ${name}?`}
      action="Delete"
      destructive
      isPending={remove.isPending}
      error={remove.error}
      onClose={onClose}
      onConfirm={() => {
        remove.mutate(undefined, {
          onSuccess: () => {
            toast({ variant: 'success', title: `${name} was deleted` });
            void navigate({ to: '/o/$orgSlug/settings/skills', params: { orgSlug: slug } });
          },
        });
      }}
    >
      Sessions that have it lose it from their next turn on. All its versions are deleted for good. To stop it
      for a while, disable it instead.
    </ConfirmDialog>
  );
}
