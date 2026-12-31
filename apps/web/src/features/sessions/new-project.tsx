import { zodResolver } from '@hookform/resolvers/zod';
import { CreateProject } from '@yoke/contracts';
import {
  Alert,
  Button,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
} from '@yoke/ui';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { errorMessage } from '../../api/api-error.ts';
import { useCreateProject } from '../../api/queries.ts';
import { useOrg } from '../shell/org-context.ts';

const slugify = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 63)
    .replace(/^-+|-+$/g, '');

const ProjectForm = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a name.')
    .refine((name) => CreateProject.shape.name.safeParse(name).success, 'This name is too long.')
    .refine((name) => slugify(name) !== '', 'Use at least one letter from a to z, or a digit.'),
});

/** Takes the dialog over for a moment. `onDone` gets the new project, or null when it was cancelled. */
export function NewProject({ onDone }: { onDone: (projectId: string | null) => void }) {
  const { slug: orgSlug } = useOrg();
  const create = useCreateProject(orgSlug);
  const form = useForm({ mode: 'onChange', resolver: zodResolver(ProjectForm), defaultValues: { name: '' } });
  const submit = form.handleSubmit(({ name }) => {
    create.mutate(
      { name, slug: slugify(name) },
      {
        onSuccess: ({ id }) => {
          onDone(id);
        },
      },
    );
  });
  return (
    <form
      noValidate
      className="grid gap-5"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <DialogHeader>
        <DialogTitle>New project</DialogTitle>
        <DialogDescription>Projects group the sessions of an organization.</DialogDescription>
      </DialogHeader>
      <Field label="Name" required error={form.formState.errors.name?.message}>
        <Input {...form.register('name')} autoFocus autoComplete="off" />
      </Field>
      {create.isError && (
        <Alert variant="destructive" title="The project was not created">
          {errorMessage(create.error)}
        </Alert>
      )}
      <DialogFooter>
        <Button
          variant="outline"
          onClick={() => {
            onDone(null);
          }}
        >
          Back
        </Button>
        <Button type="submit" loading={create.isPending}>
          Create project
        </Button>
      </DialogFooter>
    </form>
  );
}
