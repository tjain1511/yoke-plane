import {
  type CreatePlugin,
  type FoundPlugin,
  type FoundPlugins,
  type PluginSourceKind,
  type PluginUpload,
  type SessionRepositoryInput,
  SkillFolder,
  type SkillGitSource,
} from '@yoke/contracts';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  Alert,
  Button,
  Field,
  FormSection,
  Input,
  LoadingLine,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  SaveBar,
  toast,
} from '@yoke/ui';
import { FileArchive, FolderUp, Search } from 'lucide-react';
import { useRef, useState } from 'react';
import { hasCode } from '../../api/api-error.ts';
import { useCreatePlugin, useLookForPlugins, useReadPlugins } from '../../api/plugins-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useIdempotencyKey } from '../../lib/use-idempotency-key.ts';
import { RepositoryPicker } from '../git/repository-picker.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { isPlaced, nameProblem, placed, type Placement, PlacementCard } from '../skills/placement.tsx';
import { reasonOf } from '../skills/skill-problems.ts';
import { nameFrom, readFiles, toBase64 } from '../skills/skills.ts';
import { Acknowledge, PluginContentsView } from './plugin-contents.tsx';
import { AddressNeeds } from './plugin-servers.tsx';
import { partsText } from './plugins.ts';

export function NewPluginPage() {
  useDocumentTitle('Add a plugin');
  const { access } = useOrg();
  if (!access.usePlugins) return <NoPermission need="the member role to use plugins" />;
  return (
    <div className="max-w-3xl">
      <PageHeader
        title="Add a plugin"
        description="You see everything that it has and runs before anything is stored."
      />
      <NewPlugin />
    </div>
  );
}

function NewPlugin() {
  const [from, setFrom] = useState<PluginSourceKind>('git');
  return (
    <div className="grid gap-6">
      <FormSection title="Where it comes from">
        <RadioGroup
          aria-label="Where it comes from"
          value={from}
          onValueChange={(value) => {
            setFrom(value as PluginSourceKind);
          }}
        >
          <RadioGroupItem
            value="git"
            label="From a repository"
            description="A plugin, or a marketplace that lists several. It stays at the commit until you update it."
          />
          <RadioGroupItem value="upload" label="Upload" description="A folder or a zip file." />
        </RadioGroup>
      </FormSection>
      {from === 'git' ? <FromRepository /> : <Uploaded />}
    </div>
  );
}

// ---------------------------------------------------------------- A repository

function FromRepository() {
  const { slug } = useOrg();
  const look = useLookForPlugins(slug);
  const [repository, setRepository] = useState<SessionRepositoryInput | null>(null);
  const [path, setPath] = useState('');
  const [problem, setProblem] = useState<string>();
  /** What was looked at, whatever the form says by now. */
  const source = look.variables;
  const commit = look.data?.commit;
  const start = () => {
    const folder = SkillFolder.safeParse(path.trim());
    setProblem(folder.success ? undefined : sentence(folder.error.issues[0]?.message ?? ''));
    if (!folder.success || !repository) return;
    look.mutate({ ...repository, path: folder.data });
  };
  return (
    <>
      <FormSection title="Repository">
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
            hint="Optional, for a plugin that is not at the top of the repository."
            error={problem}
            className="w-full"
          >
            <Input
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              placeholder="plugins/review"
              value={path}
              onChange={(event) => {
                setPath(event.target.value);
                setProblem(undefined);
              }}
            />
          </Field>
          <Button type="submit" variant="outline" disabled={repository === null || look.isPending}>
            <Search aria-hidden />
            Look for plugins
          </Button>
        </form>
        {look.isPending && <LoadingLine glyph="cloning">Looking through the repository</LoadingLine>}
        {look.isError && (
          <Alert variant="destructive" title="The repository was not read">
            {reasonOf(look.error)}
          </Alert>
        )}
      </FormSection>
      {look.data && source && (
        <Found
          key={look.submittedAt}
          found={look.data}
          inputFor={({ path: at }, rest) =>
            commit ? { from: 'git', ...rest, source: { ...source, path: at }, commit } : null
          }
          onLookElsewhere={(elsewhere) => {
            look.mutate(elsewhere);
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- An upload

function Uploaded() {
  const { slug } = useOrg();
  const read = useReadPlugins(slug);
  const folder = useRef<HTMLInputElement>(null);
  const zip = useRef<HTMLInputElement>(null);
  const [unreadable, setUnreadable] = useState(false);
  /** The api gets it again when the plugin is added, and stores nothing before. */
  const upload = read.variables;
  const start = async (prepare: () => Promise<PluginUpload>) => {
    try {
      const prepared = await prepare();
      setUnreadable(false);
      read.mutate(prepared);
    } catch {
      setUnreadable(true);
    }
  };
  return (
    <>
      <FormSection title="Upload">
        <p className="text-sm text-muted-foreground">
          A folder that a harness takes as a plugin, for example one with .claude-plugin/plugin.json.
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
            if (files.length > 0) void start(async () => ({ files: await readFiles(files) }));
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
            if (file) void start(async () => ({ zip: toBase64(new Uint8Array(await file.arrayBuffer())) }));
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
        {read.isPending && <LoadingLine>Reading the files</LoadingLine>}
        {(unreadable || read.isError) && (
          <Alert variant="destructive" title="The files were not read">
            {unreadable ? 'The browser could not read them.' : reasonOf(read.error)}
          </Alert>
        )}
      </FormSection>
      {read.data && upload && (
        <Found
          key={read.submittedAt}
          found={read.data}
          inputFor={({ path }, rest) => ({ from: 'upload', ...rest, path, upload })}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- What was found

type Rest = Pick<CreatePlugin, 'name' | 'scope' | 'projectId' | 'onByDefault' | 'acknowledge'>;

interface FoundProps {
  found: FoundPlugins;
  inputFor: (plugin: FoundPlugin, rest: Rest) => CreatePlugin | null;
  /** Absent for an upload, which has no other places. */
  onLookElsewhere?: (source: SkillGitSource) => void;
}

/** One at a time: somebody has to see what each of them runs. */
function Found({ found: { items, truncated, harnesses }, inputFor, onLookElsewhere }: FoundProps) {
  const [chosen, setChosen] = useState(items.length === 1 ? '0' : '');
  const plugin = items[Number(chosen === '' ? -1 : chosen)];
  if (items.length === 0) {
    return (
      <Alert variant="warning" title="There is no plugin in there">
        A plugin has a manifest such as .claude-plugin/plugin.json, or folders such as skills, commands and
        hooks.
      </Alert>
    );
  }
  return (
    <div className="arrive grid gap-6">
      {items.length > 1 && (
        <FormSection title={`${String(items.length)} plugins were found`}>
          <RadioGroup aria-label="Plugins that were found" value={chosen} onValueChange={setChosen}>
            {items.map(({ name, description, elsewhere, contents, problem }, index) => (
              <RadioGroupItem
                key={index}
                value={String(index)}
                label={name === '' ? 'Without a name' : name}
                disabled={problem !== null || (contents === null && (!elsewhere || !onLookElsewhere))}
                description={
                  problem ??
                  [description, elsewhere ? 'In another repository.' : contents && partsText(contents)]
                    .filter(Boolean)
                    .join(' ')
                }
              />
            ))}
          </RadioGroup>
          {truncated && (
            <p className="text-sm text-muted-foreground">
              There are more than are shown. Look in one folder to see the others.
            </p>
          )}
        </FormSection>
      )}
      {plugin?.problem != null && (
        <Alert variant="warning" title={`${plugin.name} cannot be added`}>
          {sentence(plugin.problem)}
        </Alert>
      )}
      {plugin?.elsewhere && onLookElsewhere && (
        <Alert
          title={`${plugin.name} is in another repository`}
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (plugin.elsewhere) onLookElsewhere(plugin.elsewhere);
              }}
            >
              Look there
            </Button>
          }
        >
          {plugin.elsewhere.url ?? plugin.elsewhere.fullName}
        </Alert>
      )}
      {plugin?.contents && <AddForm key={chosen} plugin={plugin} harnesses={harnesses} inputFor={inputFor} />}
    </div>
  );
}

function AddForm({
  plugin,
  harnesses,
  inputFor,
}: {
  plugin: FoundPlugin;
  harnesses: FoundPlugins['harnesses'];
  inputFor: FoundProps['inputFor'];
}) {
  const { slug, access } = useOrg();
  const navigate = useNavigate();
  const create = useCreatePlugin(slug);
  const idempotencyKey = useIdempotencyKey();
  const [name, setName] = useState(nameFrom(plugin.name));
  const [problem, setProblem] = useState<string>();
  const [seen, setSeen] = useState(false);
  const [placement, setPlacement] = useState<Placement>({
    ...{ scope: 'personal', projectId: undefined, onByDefault: false },
  });
  const { contents } = plugin;
  if (!contents) return null;
  const { runs } = contents;
  const submit = () => {
    const wrong = nameProblem(name);
    setProblem(wrong ?? undefined);
    const input = inputFor(plugin, {
      ...{ name, ...placed(placement) },
      ...(runs !== null && { acknowledge: runs }),
    });
    if (wrong !== null || !input) return;
    create.mutate(
      { input, idempotencyKey: idempotencyKey(input) },
      {
        onSuccess: ({ id }) => {
          toast({ variant: 'success', title: `${name} was added` });
          void navigate({
            to: '/o/$orgSlug/settings/plugins/$pluginId',
            params: { orgSlug: slug, pluginId: id },
          });
        },
        onError: (error) => {
          if (hasCode(error, 'conflict')) setProblem(reasonOf(error));
        },
      },
    );
  };
  return (
    <form
      noValidate
      aria-label={`Add ${plugin.name}`}
      className="grid min-w-0 gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!create.isPending) submit();
      }}
    >
      <FormSection title={`What ${plugin.name} has`}>
        {plugin.description !== '' && <p className="text-sm wrap-anywhere">{plugin.description}</p>}
        <PluginContentsView
          contents={contents}
          harnesses={harnesses}
          remote={(server) => <AddressNeeds server={server} />}
        />
        <Field
          label="Name"
          required
          hint="In front of its commands and skills, for example /name:command. It cannot be changed later."
          error={problem}
        >
          <Input
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setProblem(undefined);
            }}
          />
        </Field>
      </FormSection>
      <PlacementCard value={placement} shared={access.manageSharedPlugins} onChange={setPlacement} />
      {runs !== null && (
        <Acknowledge checked={seen} shared={placement.scope !== 'personal'} onChange={setSeen} />
      )}
      {create.isError && problem === undefined && (
        <Alert variant="destructive" title="The plugin was not added">
          {reasonOf(create.error)}
        </Alert>
      )}
      <SaveBar>
        <Button asChild variant="outline">
          <Link to="/o/$orgSlug/settings/plugins" params={{ orgSlug: slug }}>
            Cancel
          </Link>
        </Button>
        <Button
          type="submit"

          loading={create.isPending}
          disabled={!isPlaced(placement) || (runs !== null && !seen)}
        >
          Add plugin
        </Button>
      </SaveBar>
    </form>
  );
}
