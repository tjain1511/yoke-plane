import {
  BrandLogo,
  Breadcrumb,
  BreadcrumbItem,
  Button,
  NavItem,
  PageHeader,
  Pagination,
  RailTabsList,
  RailTabsTrigger,
  Sidebar,
  type SortDirection,
  StatusBadge,
  Stepper,
  SubNav,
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
import { Files, KeyRound, LayoutList, MessagesSquare, ScrollText, Settings } from 'lucide-react';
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
        <Specimen title="Pages of one area">
          <SubNav label="Example area">
            <a href="#navigation" aria-current="page">
              Overview
            </a>
            <a href="#navigation">Compute providers</a>
            <a href="#navigation">Harness accounts</a>
          </SubNav>
        </Specimen>
        <Specimen title="Stepper">
          <Stepper label="Example steps" steps={['Provider', 'Settings', 'Validate', 'Enable']} current={2} />
        </Specimen>
      </Columns>
      <Columns>
        <Specimen title="Tabs down the edge">
          <Tabs defaultValue="overview" orientation="vertical" className="flex w-fit gap-4">
            <RailTabsList aria-label="Parts of an example" className="border-r border-border">
              <RailTabsTrigger value="overview" icon={LayoutList}>
                Overview
              </RailTabsTrigger>
              <RailTabsTrigger value="files" icon={Files} mark markLabel="Not saved">
                Files
              </RailTabsTrigger>
              <RailTabsTrigger value="access" icon={KeyRound} mark={2} markLabel="2 people can get in">
                Access
              </RailTabsTrigger>
            </RailTabsList>
            <TabsContent value="overview">What it is.</TabsContent>
            <TabsContent value="files">What it has.</TabsContent>
            <TabsContent value="access">Who gets in.</TabsContent>
          </Tabs>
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
              actions={<Button>New chat</Button>}
            />
          </div>
        </div>
      </Specimen>
    </div>
  );
}
