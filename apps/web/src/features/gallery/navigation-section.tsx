import {
  Badge,
  BrandLogo,
  DangerAction,
  DangerZone,
  Facts,
  Field,
  FormSection,
  Input,
  List,
  ListRow,
  Panel,
  SaveBar,
  Section,
  SettingsNav,
  SettingsNavGroup,
  SettingsNavItem,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  IconTabsList,
  IconTabsTrigger,
  NavItem,
  PageHeader,
  Pagination,
  Sidebar,
  type SortDirection,
  StatusBadge,
  Stepper,
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
  TableSortHead,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@yoke/ui';
import { Files, KeyRound, LayoutList, MessagesSquare, Plug, ScrollText, Settings } from 'lucide-react';
import { useState } from 'react';
import { Columns, Specimen } from './specimen.tsx';

const SESSIONS = [
  { name: 'Fix the login redirect', owner: 'Ada', status: 'running' },
  { name: 'Update dependencies', owner: 'Grace', status: 'paused' },
  { name: 'Write release notes', owner: 'Alan', status: 'failed' },
] as const;

const PAGES = 3;

function SessionTable() {
  const [direction, setDirection] = useState<SortDirection>('ascending');
  const [page, setPage] = useState(1);
  const rows = SESSIONS.toSorted(
    (a, b) => a.name.localeCompare(b.name) * (direction === 'ascending' ? 1 : -1),
  );
  return (
    <>
      <Table label="Example sessions">
        <TableHeader>
          <TableRow>
            <TableSortHead direction={direction} onSort={setDirection}>
              Name
            </TableSortHead>
            <TableHead scope="col">Owner</TableHead>
            <TableHead scope="col">Machine</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ name, owner, status }) => (
            <TableRow key={name}>
              <TableCell className="font-medium">{name}</TableCell>
              <TableCell>{owner}</TableCell>
              <TableCell>
                <StatusBadge kind="machine" status={status} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Pagination
        onPrevious={
          page > 1
            ? () => {
                setPage(page - 1);
              }
            : undefined
        }
        onNext={
          page < PAGES
            ? () => {
                setPage(page + 1);
              }
            : undefined
        }
      >
        Page {page}
      </Pagination>
    </>
  );
}

function ExampleSettingsNav({ label, variant }: { label: string; variant: 'list' | 'tiles' }) {
  return (
    <SettingsNav label={label} variant={variant}>
      <SettingsNavGroup title="Agents">
        <SettingsNavItem icon={Plug} description="Tools that agents may call.">
          <a href="#navigation" aria-current={variant === 'list' ? 'page' : undefined}>
            Connectors
          </a>
        </SettingsNavItem>
        <SettingsNavItem icon={Settings} description="Subscriptions that agents run on.">
          <a href="#navigation">Harness accounts</a>
        </SettingsNavItem>
      </SettingsNavGroup>
    </SettingsNav>
  );
}

/** The three patterns that every page of the settings is made of, and what ends a page. */
export function PagesSection() {
  return (
    <div className="grid grid-cols-1 gap-8">
      <Section
        headingAs="h3"
        title="A list"
        description="Each row leads to a page with the rest."
        action={
          <Button size="sm" variant="outline">
            Add another
          </Button>
        }
      >
        <List label="Example list">
          <ListRow
            headingAs="p"
            linked
            title={<a href="#pages">Issue tracker</a>}
            status={<Badge variant="success">Enabled</Badge>}
            description="Reads and writes issues."
            meta={['12 tools', 'Whole organization']}
          />
          <ListRow
            headingAs="p"
            title="Laptop key"
            meta={['Never used']}
            actions={
              <Button size="sm" variant="outline">
                Remove
              </Button>
            }
          />
        </List>
      </Section>
      <div className="grid grid-cols-1 gap-6">
        <FormSection
          headingAs="h3"
          title="A form"
          description="Labels stand beside the controls where there is room."
        >
          <Field label="Name" hint="Members see it." required>
            <Input defaultValue="Nightly" />
          </Field>
        </FormSection>
        <SaveBar>
          <Button variant="outline">Cancel</Button>
          <Button>Save</Button>
        </SaveBar>
      </div>
      <Section headingAs="h3" title="A report" description="Facts that nobody changes here.">
        <Panel>
          <Facts
            label="Example facts"
            facts={[
              { name: 'Created by', value: 'Ada' },
              { name: 'Used by', value: '3 projects' },
            ]}
          />
        </Panel>
      </Section>
      <DangerZone headingAs="h3">
        <DangerAction title="Delete this connector" description="Sessions lose its tools at their next turn.">
          <Button variant="outline" className="text-destructive">
            Delete
          </Button>
        </DangerAction>
      </DangerZone>
    </div>
  );
}

export function NavigationSection() {
  return (
    <div className="grid gap-8">
      <Columns>
        <Specimen title="Tabs">
          <Tabs defaultValue="chat">
            <TabsList aria-label="Session views">
              <TabsTrigger value="chat">Chat</TabsTrigger>
              <TabsTrigger value="files">Files</TabsTrigger>
              <TabsTrigger value="audit" disabled>
                Audit
              </TabsTrigger>
            </TabsList>
            <TabsContent value="chat">The conversation.</TabsContent>
            <TabsContent value="files">Changed files.</TabsContent>
          </Tabs>
        </Specimen>
        <Specimen title="Breadcrumb">
          <Breadcrumb>
            <BreadcrumbItem>
              <a href="#navigation">Acme</a>
            </BreadcrumbItem>
            <BreadcrumbItem>
              <a href="#navigation">Website</a>
            </BreadcrumbItem>
            <BreadcrumbItem current>Fix the login redirect</BreadcrumbItem>
          </Breadcrumb>
        </Specimen>
      </Columns>
      <Columns>
        <Specimen title="Navigation of the settings">
          <ExampleSettingsNav label="Example settings" variant="list" />
        </Specimen>
        <Specimen title="The same as a page, in a narrow window">
          <ExampleSettingsNav label="Example settings on a phone" variant="tiles" />
        </Specimen>
      </Columns>
      <Columns>
        <Specimen title="Stepper">
          <Stepper label="Example steps" steps={['Provider', 'Settings', 'Validate', 'Enable']} current={2} />
        </Specimen>
      </Columns>
      <Columns>
        <Specimen title="Tabs with pictures, with room and without">
          {['w-120', 'w-80'].map((width) => (
            <Tabs key={width} defaultValue="overview" className="min-w-0 grid-cols-1 gap-3">
              <div className={`${width} @container/tabs max-w-full border-b border-border`}>
                <IconTabsList aria-label={`Parts of an example, ${width === 'w-80' ? 'narrow' : 'wide'}`}>
                  <IconTabsTrigger value="overview" icon={LayoutList}>
                    Overview
                  </IconTabsTrigger>
                  <IconTabsTrigger value="files" icon={Files} mark markLabel="Not saved">
                    Files
                  </IconTabsTrigger>
                  <IconTabsTrigger value="access" icon={KeyRound} mark={2} markLabel="2 people can get in">
                    Access
                  </IconTabsTrigger>
                </IconTabsList>
              </div>
              <TabsContent value="overview">What it is.</TabsContent>
              <TabsContent value="files">What it has.</TabsContent>
              <TabsContent value="access">Who gets in.</TabsContent>
            </Tabs>
          ))}
        </Specimen>
      </Columns>
      <Specimen title="Table and pagination">
        <SessionTable />
      </Specimen>
      <Specimen title="Empty table">
        <Table label="Empty example">
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Name</TableHead>
              <TableHead scope="col">Owner</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableEmpty colSpan={2}>No sessions match these filters.</TableEmpty>
          </TableBody>
        </Table>
      </Specimen>
    </div>
  );
}

export function ShellSection() {
  return (
    <div className="grid gap-8">
      <Specimen title="Sidebar and page header">
        <div className="overflow-hidden rounded-xl border border-border md:flex">
          <div className="border-b border-border bg-muted/40 md:w-64 md:border-r md:border-b-0">
            <Sidebar navigationLabel="Example" brand={<BrandLogo />}>
              <NavItem href="#shell" icon={MessagesSquare} active badge="3">
                All sessions
              </NavItem>
              <NavItem href="#shell" icon={ScrollText}>
                Audit
              </NavItem>
              <NavItem href="#shell" icon={Settings}>
                Settings
              </NavItem>
            </Sidebar>
          </div>
          <div className="min-w-0 flex-1 p-6">
            <PageHeader
              headingAs="h4"
              title="All sessions"
              description="Conversations with agents, each on its own machine."
              action={<Button>New chat</Button>}
            />
          </div>
        </div>
      </Specimen>
    </div>
  );
}
