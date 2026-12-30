import {
  type CreateSkill,
  type FoundSkill,
  type FoundSkills,
  type SessionRepositoryInput,
  type SkillContent,
  SkillFolder,
  type SkillGitSource,
  SkillName,
  type SkillScope,
  type SkillSourceKind,
} from '@yoke/contracts';
import { Link, useNavigate } from '@tanstack/react-router';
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
  Checkbox,
  Field,
  Input,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusGlyph,
  StatusText,
  Switch,
  toast,
} from '@yoke/ui';
import { FileArchive, FolderUp, Search } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { hasCode } from '../../api/api-error.ts';
import { useProjects } from '../../api/queries.ts';
import {
  useCreateSkill,
  useLookForSkills,
  useReadSkills,
  useSkillTemplates,
} from '../../api/skills-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useIdempotencyKey } from '../../lib/use-idempotency-key.ts';
import { RepositoryPicker } from '../git/repository-picker.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { type ContentProblems, EMPTY_CONTENT, SkillEditor } from './skill-editor.tsx';
import { checkContent, problemsOf, reasonOf } from './skill-problems.ts';
import { nameFrom, readFiles } from './skills.ts';

export function NewSkillPage() {
  useDocumentTitle('Add a skill');
  const { slug, access } = useOrg();
  if (!access.useSkills) return <NoPermission need="the member role to use skills" />;
  return (
    <div className="max-w-3xl">
      <Breadcrumb className="mb-3">
        <BreadcrumbItem>
          <Link to="/o/$orgSlug/settings/skills" params={{ orgSlug: slug }}>
            Skills
          </Link>
        </BreadcrumbItem>
        <BreadcrumbItem current>Add skill</BreadcrumbItem>
      </Breadcrumb>
      <PageHeader title="Add a skill" description="Write it here, or take one that already has a SKILL.md." />
      <NewSkill />
    </div>
  );
}

interface Placement {
  scope: SkillScope;
  projectId: string | undefined;
  onByDefault: boolean;
}

const placed = ({ scope, projectId, onByDefault }: Placement) => ({
  ...{ scope, onByDefault },
  ...(scope === 'project' && projectId !== undefined && { projectId }),
});

function NewSkill() {
  const [from, setFrom] = useState<SkillSourceKind>('written');
  const [placement, setPlacement] = useState<Placement>({
    ...{ scope: 'personal', projectId: undefined, onByDefault: false },
  });
  const place = <PlacementCard value={placement} onChange={setPlacement} />;
  return (
    <div className="grid gap-6">
      <Section title="Where it comes from">
        <RadioGroup
          aria-label="Where it comes from"
          value={from}
          onValueChange={(value) => {
            setFrom(value as SkillSourceKind);
          }}
        >
          <RadioGroupItem value="written" label="Write it here" description="From nothing or a template." />
          <RadioGroupItem
            value="upload"
            label="Upload"
            description="A folder or a zip file, with one skill or several."
          />
          <RadioGroupItem
            value="git"
            label="From a repository"
            description="A public one, or one that your git account can read. It stays at the commit until you read it again."
          />
        </RadioGroup>
      </Section>
      {from === 'written' ? (
        <Written placement={placement}>{place}</Written>
      ) : from === 'upload' ? (
        <Uploaded placement={placement}>{place}</Uploaded>
      ) : (
        <FromRepository placement={placement}>{place}</FromRepository>
      )}
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <Card>
    <CardHeader>
      <CardTitle as="h2">{title}</CardTitle>
    </CardHeader>
    <CardContent className="grid gap-5">{children}</CardContent>
  </Card>
);

interface SourceProps {
  placement: Placement;
  /** Who can use it: the same for every source. */
  children: ReactNode;
}

const isPlaced = ({ scope, projectId }: Placement) => scope !== 'project' || projectId !== undefined;

function PlacementCard({ value, onChange }: { value: Placement; onChange: (value: Placement) => void }) {
  const { slug, access } = useOrg();
  const projects = useProjects(slug).data?.items ?? [];
  const { scope, projectId, onByDefault } = value;
  const shared = access.manageSharedSkills;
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
function nameProblem(name: string): string | null {
  const parsed = SkillName.safeParse(name);
  if (parsed.success) return null;
  return name === '' ? 'Give it a name.' : sentence(`The name: ${parsed.error.issues[0]?.message ?? ''}`);
}

// ---------------------------------------------------------------- Written here

const NOTHING = 'nothing';

function Written({ placement, children }: SourceProps) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const templates = useSkillTemplates(slug).data?.items ?? [];
  const create = useCreateSkill(slug);
  const idempotencyKey = useIdempotencyKey();
  const [template, setTemplate] = useState(NOTHING);
  const [name, setName] = useState('');
  const [content, setContent] = useState<SkillContent>(EMPTY_CONTENT);
  const [problems, setProblems] = useState<ContentProblems & { name?: string }>({});
  const submit = () => {
    const checked = checkContent(content);
    const wrongName = nameProblem(name);
    const found = { ...(checked.ok ? {} : checked.problems), ...(wrongName !== null && { name: wrongName }) };
    setProblems(found);
    if (!checked.ok || wrongName !== null) return;
    const input: CreateSkill = {
      from: 'written',
      name,
      ...placed(placement),
      content: checked.content,
    };
    create.mutate(
      { input, idempotencyKey: idempotencyKey(input) },
      {
        onSuccess: ({ id }) => {
          toast({ variant: 'success', title: `${name} was added` });
          void navigate({
            to: '/o/$orgSlug/settings/skills/$skillId',
            params: { orgSlug: slug, skillId: id },
          });
        },
        onError: (error) => {
          setProblems(hasCode(error, 'conflict') ? { name: reasonOf(error) } : (problemsOf(error) ?? {}));
        },
      },
    );
  };
  return (
    <form
      noValidate
      aria-label="New skill"
      className="grid gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!create.isPending) submit();
      }}
    >
      <Section title="What it says">
        {templates.length > 0 && (
          <Field label="Start from" hint="Replaces what is written below.">
            <Select
              value={template}
              onValueChange={(next) => {
                setTemplate(next);
                const chosen = templates.find((one) => one.name === next);
                setName(chosen?.name ?? '');
                setContent(chosen?.content ?? EMPTY_CONTENT);
                setProblems({});
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NOTHING}>Nothing</SelectItem>
                {templates.map((one) => (
                  <SelectItem key={one.name} value={one.name}>
                    {one.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        <Field
          label="Name"
          required
          hint="Lower-case letters, digits and hyphens. It cannot be changed later."
          error={problems.name}
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            value={name}
            placeholder="review-a-change"
            onChange={(event) => {
              setName(event.target.value);
              setProblems(({ name: _name, ...others }) => others);
            }}
          />
        </Field>
        <SkillEditor
          value={content}
          problems={problems}
          onChange={(change) => {
            setContent((current) => ({ ...current, ...change }));
            setProblems((current) =>
              Object.fromEntries(Object.entries(current).filter(([field]) => !(field in change))),
            );
          }}
        />
      </Section>
      {children}
      {create.isError && Object.keys(problems).length === 0 && (
        <Alert variant="destructive" title="The skill was not added">
          {reasonOf(create.error)}
        </Alert>
      )}
      <Button
        type="submit"
        className="justify-self-end"
        loading={create.isPending}
        disabled={!isPlaced(placement)}
      >
        Add skill
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------- An upload

function Uploaded({ placement, children }: SourceProps) {
  const { slug } = useOrg();
  const read = useReadSkills(slug);
  const folder = useRef<HTMLInputElement>(null);
  const zip = useRef<HTMLInputElement>(null);
  const [unreadable, setUnreadable] = useState(false);
  const readFolder = async (files: File[]) => {
    try {
      const upload = { files: await readFiles(files) };
      setUnreadable(false);
      read.mutate(upload);
    } catch {
      setUnreadable(true);
    }
  };
  return (
    <>
      <Section title="Upload">
        <p className="text-sm text-muted-foreground">
          A skill is a folder with a SKILL.md. Every one that is in there is listed before anything is stored.
        </p>
        <input
          ref={folder}
          type="file"
          hidden
          multiple
          aria-label="Choose a folder"
          // React has no name for it. Every browser does.
          {...{ webkitdirectory: '' }}
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = '';
            if (files.length > 0) void readFolder(files);
          }}
        />
        <input
          ref={zip}
          type="file"
          hidden
          accept=".zip,application/zip"
          aria-label="Choose a zip file"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            setUnreadable(false);
            read.mutate(file);
          }}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={read.isPending}
            onClick={() => {
              folder.current?.click();
            }}
          >
            <FolderUp aria-hidden />
            Choose a folder
          </Button>
          <Button
            variant="outline"
            disabled={read.isPending}
            onClick={() => {
              zip.current?.click();
            }}
          >
            <FileArchive aria-hidden />
            Choose a zip file
          </Button>
        </div>
        {read.isPending && <Looking>Reading the files…</Looking>}
        {(unreadable || read.isError) && (
          <Alert variant="destructive" title="The files were not read">
            {unreadable ? 'The browser could not read them.' : reasonOf(read.error)}
          </Alert>
        )}
      </Section>
      {read.data && !read.isPending && (
        <Found
          key={read.submittedAt}
          found={read.data}
          placement={placement}
          inputFor={(skill, name) =>
            skill.content && { from: 'upload', name, ...placed(placement), content: skill.content }
          }
        >
          {children}
        </Found>
      )}
    </>
  );
}

const Looking = ({ children }: { children: string }) => (
  <p role="status" className="arrive flex items-center gap-2 text-sm text-info">
    <StatusGlyph state="tool" />
    <StatusText>{children}</StatusText>
  </p>
);

// ---------------------------------------------------------------- A repository

function FromRepository({ placement, children }: SourceProps) {
  const { slug } = useOrg();
  const look = useLookForSkills(slug);
  const [repository, setRepository] = useState<SessionRepositoryInput | null>(null);
  const [path, setPath] = useState('');
  const [problem, setProblem] = useState<string>();
  /** What was looked at, whatever the form says by now. */
  const source = look.variables;
  const start = () => {
    const folder = SkillFolder.safeParse(path.trim());
    setProblem(folder.success ? undefined : sentence(folder.error.issues[0]?.message ?? ''));
    if (!folder.success || !repository) return;
    look.mutate({ ...repository, path: folder.data });
  };
  return (
    <>
      <Section title="Repository">
        <form
          noValidate
          aria-label="Repository"
          className="grid justify-items-start gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!look.isPending) start();
          }}
        >
          <div className="grid justify-items-start gap-2">
            <RepositoryPicker value={repository} onChange={setRepository} />
            <p className="text-xs text-muted-foreground">
              Nothing is changed in it. Where git is turned off there is nothing to choose.
            </p>
          </div>
          <Field
            label="Folder"
            hint="Optional. Without it, the whole repository is searched."
            error={problem}
            className="w-full"
          >
            <Input
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              placeholder="skills/review"
              value={path}
              onChange={(event) => {
                setPath(event.target.value);
                setProblem(undefined);
              }}
            />
          </Field>
          <Button type="submit" variant="outline" disabled={repository === null || look.isPending}>
            <Search aria-hidden />
            Look for skills
          </Button>
        </form>
        {look.isPending && <Looking>Looking through the repository…</Looking>}
        {look.isError && (
          <Alert variant="destructive" title="The repository was not read">
            {reasonOf(look.error)}
          </Alert>
        )}
      </Section>
      {look.data && source && !look.isPending && (
        <Found
          key={look.submittedAt}
          found={look.data}
          placement={placement}
          inputFor={(skill, name) => ({
            ...{ from: 'git', name, ...placed(placement) },
            source: below(source, skill.path),
            ...(look.data.commit !== null && { commit: look.data.commit }),
          })}
        >
          {children}
        </Found>
      )}
    </>
  );
}

const below = (source: SkillGitSource, path: string): SkillGitSource => ({ ...source, path });

// ---------------------------------------------------------------- What was found

interface FoundProps {
  found: FoundSkills;
  placement: Placement;
  inputFor: (skill: FoundSkill, name: string) => CreateSkill | null;
  children: ReactNode;
}

type Added = { state: 'added' } | { state: 'failed'; reason: string };

/** Several can be added at once, each on its own: one that is refused does not keep back the others. */
function Found({ found: { items, truncated }, placement, inputFor, children }: FoundProps) {
  const { slug } = useOrg();
  const navigate = useNavigate();
  const create = useCreateSkill(slug);
  const only = items.length === 1 && items[0]?.addable ? [items[0].path] : [];
  const [chosen, setChosen] = useState<readonly string[]>(only);
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  const [results, setResults] = useState<Readonly<Record<string, Added>>>({});
  const [adding, setAdding] = useState(false);
  const keys = useRef(new Map<string, string>());
  const nameOf = ({ path, name }: FoundSkill) => names[path] ?? nameFrom(name);
  const waiting = items.filter(({ path }) => chosen.includes(path) && results[path]?.state !== 'added');

  const add = async () => {
    setAdding(true);
    let failed = false;
    for (const skill of waiting) {
      const name = nameOf(skill);
      const input = inputFor(skill, name);
      const wrong = nameProblem(name);
      let result: Added = { state: 'added' };
      if (wrong !== null) result = { state: 'failed', reason: wrong };
      else if (input) {
        const body = JSON.stringify(input);
        const idempotencyKey = keys.current.get(body) ?? crypto.randomUUID();
        keys.current.set(body, idempotencyKey);
        try {
          await create.mutateAsync({ input, idempotencyKey });
        } catch (error) {
          result = { state: 'failed', reason: reasonOf(error) };
        }
      }
      failed ||= result.state === 'failed';
      setResults((current) => ({ ...current, [skill.path]: result }));
    }
    setAdding(false);
    if (failed) return;
    toast({
      variant: 'success',
      title: waiting.length === 1 ? 'The skill was added' : `${String(waiting.length)} skills were added`,
    });
    void navigate({ to: '/o/$orgSlug/settings/skills', params: { orgSlug: slug } });
  };

  if (items.length === 0) {
    return (
      <Alert variant="warning" title="There is no skill in there">
        A skill is a folder with a file named SKILL.md.
      </Alert>
    );
  }
  return (
    <form
      noValidate
      aria-label="Skills to add"
      className="arrive grid gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!adding && waiting.length > 0) void add();
      }}
    >
      <Section
        title={items.length === 1 ? 'One skill was found' : `${String(items.length)} skills were found`}
      >
        <ul aria-label="Skills that were found" className="grid gap-5">
          {items.map((skill) => (
            <FoundRow
              key={skill.path}
              skill={skill}
              name={nameOf(skill)}
              checked={chosen.includes(skill.path)}
              busy={adding}
              result={results[skill.path]}
              onCheckedChange={(checked) => {
                setChosen(checked ? [...chosen, skill.path] : chosen.filter((path) => path !== skill.path));
              }}
              onNameChange={(name) => {
                setNames({ ...names, [skill.path]: name });
              }}
            />
          ))}
        </ul>
        {truncated && (
          <p className="text-sm text-muted-foreground">
            There are more than are shown. Look in one folder to see the others.
          </p>
        )}
      </Section>
      {children}
      <Button
        type="submit"
        className="justify-self-end"
        loading={adding}
        disabled={waiting.length === 0 || !isPlaced(placement)}
      >
        {waiting.length > 1 ? `Add ${String(waiting.length)} skills` : 'Add skill'}
      </Button>
    </form>
  );
}

function FoundRow({
  skill,
  name,
  checked,
  busy,
  result,
  onCheckedChange,
  onNameChange,
}: {
  skill: FoundSkill;
  name: string;
  checked: boolean;
  busy: boolean;
  result: Added | undefined;
  onCheckedChange: (checked: boolean) => void;
  onNameChange: (name: string) => void;
}) {
  const { path, description, addable, problem, ignored } = skill;
  const added = result?.state === 'added';
  const label = skill.name === '' ? path : skill.name;
  return (
    <li className="flex items-start gap-3">
      <Checkbox
        className="mt-0.5"
        aria-label={`Add ${label}`}
        checked={checked}
        disabled={!addable || added || busy}
        onCheckedChange={(next) => {
          onCheckedChange(next === true);
        }}
      />
      <div className="grid min-w-0 flex-1 gap-1.5 text-sm">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-mono font-medium wrap-anywhere">{label}</span>
          {path !== '' && (
            <span className="font-mono text-xs text-muted-foreground wrap-anywhere">{path}</span>
          )}
          {added && <Badge variant="success">Added</Badge>}
        </p>
        {description !== '' && <p className="wrap-anywhere">{description}</p>}
        {problem !== null && <p className="text-xs text-warning wrap-anywhere">{sentence(problem)}</p>}
        {ignored.length > 0 && (
          <p className="text-xs text-muted-foreground wrap-anywhere">Left out: {ignored.join(', ')}</p>
        )}
        {checked && !added && (
          <Field
            label={`Name of ${label}`}
            error={result?.state === 'failed' ? result.reason : undefined}
            className="max-w-sm"
          >
            <Input
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              value={name}
              onChange={(event) => {
                onNameChange(event.target.value);
              }}
            />
          </Field>
        )}
      </div>
    </li>
  );
}
