import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Field,
  Input,
  PickerList,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  toast,
  Tooltip,
} from '@yoke/ui';
import { Copy, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Columns, Row, Specimen } from './specimen.tsx';

function ContextMenuExample() {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="rounded-lg border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
          Right click or long press
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem>
          <Pencil aria-hidden />
          Rename
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem destructive>
          <Trash2 aria-hidden />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function MenuExample() {
  const [showArchived, setShowArchived] = useState(true);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">Open menu</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>Session</DropdownMenuLabel>
        <DropdownMenuItem>
          <Pencil aria-hidden />
          Rename
          <DropdownMenuShortcut>R</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem disabled>
          <Copy aria-hidden />
          Duplicate
        </DropdownMenuItem>
        <DropdownMenuCheckboxItem checked={showArchived} onCheckedChange={setShowArchived}>
          Show archived
        </DropdownMenuCheckboxItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem>Website</DropdownMenuItem>
            <DropdownMenuItem>Platform</DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive>
          <Trash2 aria-hidden />
          Close session
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PickerExample() {
  const [value, setValue] = useState('daytona');
  return (
    <div className="max-w-80 rounded-lg border border-border bg-popover p-1">
      <PickerList
        label="Compute provider"
        value={value}
        onSelect={setValue}
        searchFrom={3}
        options={[
          { value: 'local', label: 'Local', description: 'Runs on this machine' },
          { value: 'daytona', label: 'Daytona: team-eu', description: 'MicroVM, 4 CPU, 8 GiB' },
          { value: 'railway', label: 'Railway: trial', problem: 'does not have Codex' },
        ]}
      />
    </div>
  );
}

export function OverlaysSection() {
  return (
    <Columns>
      <Specimen title="Dialog and alert dialog">
        <Row>
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="outline">Open dialog</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Rename session</DialogTitle>
                <DialogDescription>Everyone in the project sees this name.</DialogDescription>
              </DialogHeader>
              <Field label="Session name">
                <Input defaultValue="Fix the login redirect" />
              </Field>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">Cancel</Button>
                </DialogClose>
                <DialogClose asChild>
                  <Button>Save</Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="destructive">Open alert dialog</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Close this session?</AlertDialogTitle>
                <AlertDialogDescription>
                  The machine is deleted with any work that was not pushed. The conversation is kept.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep it</AlertDialogCancel>
                <AlertDialogAction>Close session</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </Row>
      </Specimen>
      <Specimen title="Menus and popover">
        <Row>
          <MenuExample />
          <ContextMenuExample />
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline">Open popover</Button>
            </PopoverTrigger>
            <PopoverContent aria-label="Expiry details">
              The machine stops after 30 minutes without activity.
            </PopoverContent>
          </Popover>
        </Row>
      </Specimen>
      <Specimen title="Picker list">
        <PickerExample />
      </Specimen>
      <Specimen title="Sheet and tooltip">
        <Row>
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="outline">Open sheet</Button>
            </SheetTrigger>
            <SheetContent>
              <SheetHeader>
                <SheetTitle>Session details</SheetTitle>
                <SheetDescription>Settings that apply to this session.</SheetDescription>
              </SheetHeader>
            </SheetContent>
          </Sheet>
          <Tooltip content="Shown on hover and on keyboard focus">
            <Button variant="outline">Show tooltip</Button>
          </Tooltip>
        </Row>
      </Specimen>
      <Specimen title="Toast">
        <Row>
          <Button
            variant="outline"
            onClick={() =>
              toast({ variant: 'success', title: 'Session created', description: 'The machine is starting.' })
            }
          >
            Success toast
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              toast({
                variant: 'destructive',
                title: 'Message not sent',
                action: {
                  label: 'Retry',
                  hint: 'Send the message again from the composer',
                  onSelect: () => toast({ title: 'Sending again' }),
                },
              })
            }
          >
            Error toast
          </Button>
        </Row>
      </Specimen>
    </Columns>
  );
}
