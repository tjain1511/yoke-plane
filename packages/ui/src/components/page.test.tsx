import { render, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { axeViolations, setWindowWidth } from '../testing/index.ts';
import { AppShell, TopBar } from './app-shell.tsx';
import { Button } from './button.tsx';
import { Dialog, DialogContent, DialogTitle } from './dialog.tsx';
import { Field } from './field.tsx';
import { Input } from './input.tsx';
import { DangerAction, DangerZone, FormSection, List, ListRow, PageHeader, SaveBar } from './page.tsx';

const Page = () => (
  <AppShell sidebar={<p>Navigation</p>} topBar={<TopBar />}>
    <PageHeader title="Keys" description="What they open." action={<Button>Add key</Button>} />
    <List label="Keys">
      <ListRow linked title={<a href="#one">One</a>} meta={['Never used', null, false, 'Yours']} />
    </List>
    <DangerZone>
      <DangerAction title="Delete all" description="For good.">
        <Button>Delete</Button>
      </DangerAction>
    </DangerZone>
  </AppShell>
);

it('PageHeader has its action beside the title, and at the bottom of a phone', () => {
  const { unmount } = render(<Page />);
  expect(within(screen.getByRole('main')).getByRole('button', { name: 'Add key' })).toBeInTheDocument();
  unmount();
  setWindowWidth(390);
  render(<Page />);
  // Once, and after everything else of the page.
  const action = screen.getByRole('button', { name: 'Add key' });
  expect(screen.getByRole('main')).not.toContainElement(action);
});

it('a page of a list and a danger zone is accessible, and leaves out what is not there', async () => {
  const { container } = render(<Page />);
  expect(within(screen.getByRole('list', { name: 'Keys' })).getByRole('listitem')).toHaveTextContent(
    'OneNever used · Yours',
  );
  expect(screen.getByRole('heading', { level: 2, name: 'Danger zone' })).toBeInTheDocument();
  expect(await axeViolations(container)).toEqual([]);
});

const Form = () => (
  <form aria-label="Key">
    <FormSection title="About">
      <Field label="Name" hint="Members see it." error="Enter a name.">
        <Input />
      </Field>
    </FormSection>
    <SaveBar>
      <Button>Save</Button>
    </SaveBar>
  </form>
);

it('a form keeps labels, hints and errors with their control, on a page and in a dialog', async () => {
  const { container, unmount } = render(<Form />);
  const described = () => expect(screen.getByRole('textbox', { name: 'Name' }));
  described().toHaveAccessibleDescription(/Members see it\..*Enter a name\./);
  expect(await axeViolations(container)).toEqual([]);
  unmount();
  render(
    <Dialog open>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Edit</DialogTitle>
        <Form />
      </DialogContent>
    </Dialog>,
  );
  described().toHaveAccessibleDescription(/Members see it\..*Enter a name\./);
  expect(await axeViolations(screen.getByRole('dialog'))).toEqual([]);
});
