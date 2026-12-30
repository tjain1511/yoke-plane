import { PERSONAL_KINDS, SecretSourceKind } from '@yoke/contracts';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  Alert,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  Field,
  Input,
  PageHeader,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
} from '@yoke/ui';
import { useState } from 'react';
import { errorMessage, hasCode } from '../../api/api-error.ts';
import { useProjects } from '../../api/queries.ts';
import { useCreateSecretSource } from '../../api/secrets-queries.ts';
import { sentence } from '../../lib/format.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { NoPermission } from '../shell/no-permission.tsx';
import { useOrg } from '../shell/org-context.ts';
import { EXPOSURE } from './secrets.ts';
import { SourceForm } from './source-form.tsx';
import { NEW_SOURCE } from './source-values.ts';

export function NewSecretSourcePage() {
  useDocumentTitle('Add a connection');
  const { access } = useOrg();
  if (!access.useSecrets) return <NoPermission need="the member role to add connections" />;
  return <NewSource />;
}

const EVERY_PROJECT = 'all';
const ONLY_ME = 'me';
const NAME_LIMIT = 100;

function NewSource() {
  const { slug, access } = useOrg();
  const navigate = useNavigate();
  const projects = useProjects(slug);
  const create = useCreateSecretSource(slug);
  const [name, setName] = useState('');
  const [project, setProject] = useState(access.manageSecrets ? EVERY_PROJECT : ONLY_ME);
  const personal = project === ONLY_ME;
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  // The API says only by its code that a name is taken.
  const taken = hasCode(create.error, 'conflict') ? sentence(errorMessage(create.error)) : null;
  return (
    <>
      <Breadcrumb className="mb-3">
        <BreadcrumbItem>
          <Link to="/o/$orgSlug/settings/secrets" params={{ orgSlug: slug }}>
            Connections
          </Link>
        </BreadcrumbItem>
        <BreadcrumbItem current>Add a connection</BreadcrumbItem>
      </Breadcrumb>
      <PageHeader
        title="Add a connection"
        description={
          access.manageSecrets
            ? 'Where values come from. Which sessions get them is the next step.'
            : 'Only your own sessions get anything from it, and nobody else sees it. Which of them is the next step.'
        }
      />
      <div className="grid max-w-2xl grid-cols-1 gap-6">
        <Alert title="Sessions can read what you give them">{EXPOSURE}</Alert>
        <SourceForm
          initial={NEW_SOURCE}
          exists={false}
          kinds={personal ? PERSONAL_KINDS : SecretSourceKind.options}
          submitLabel="Add connection"
          failure="The connection was not added"
          error={create.error}
          explained={taken !== null}
          isPending={create.isPending}
          leave={
            <Button asChild variant="outline">
              <Link to="/o/$orgSlug/settings/secrets" params={{ orgSlug: slug }}>
                Cancel
              </Link>
            </Button>
          }
          accept={() => {
            const problem = name.trim() === '' ? 'Enter a name.' : null;
            setNameProblem(problem);
            return problem === null;
          }}
          onSubmit={(input) => {
            void create.run(
              {
                ...input,
                name: name.trim(),
                scope: personal ? 'personal' : 'organization',
                ...(!personal && project !== EVERY_PROJECT && { projectId: project }),
              },
              {
                onSuccess: (source) => {
                  toast({ variant: 'success', title: `${source.name} was added` });
                  void navigate({
                    to: '/o/$orgSlug/settings/secrets/$sourceId',
                    params: { orgSlug: slug, sourceId: source.id },
                  });
                },
              },
            );
          }}
        >
          <Field
            label="Name"
            required
            hint={
              personal
                ? 'It is in the message of a turn that failed because of it.'
                : 'Members see it, and it is in the message of a turn that failed because of it.'
            }
            error={nameProblem ?? taken}
          >
            <Input
              autoComplete="off"
              maxLength={NAME_LIMIT}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setNameProblem(null);
              }}
            />
          </Field>
          {access.manageSecrets && (
            <Field label="Can be used by" hint="This cannot be changed later.">
              <Select value={project} onValueChange={setProject}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={EVERY_PROJECT}>Every project</SelectItem>
                  {(projects.data?.items ?? []).map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      Only {item.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={ONLY_ME}>Only my own sessions</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
        </SourceForm>
      </div>
    </>
  );
}
