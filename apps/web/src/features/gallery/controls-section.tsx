import {
  Button,
  type ButtonProps,
  Checkbox,
  Field,
  IconButton,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
  SecretInput,
  SecretTextarea,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from '@yoke/ui';
import { Plus, Trash2 } from 'lucide-react';
import { Columns, Row, Specimen } from './specimen.tsx';

// Hover and focus are drawn permanently here so that a still picture shows them.
const HOVERED: Record<NonNullable<ButtonProps['variant']>, string> = {
  default: 'bg-primary/90',
  secondary: 'bg-secondary/70',
  outline: 'bg-accent text-accent-foreground',
  ghost: 'bg-accent text-accent-foreground',
  destructive: 'bg-destructive/90',
  link: 'decoration-2',
};
const FOCUSED = 'outline-2 outline-offset-2 outline-ring';
const VARIANTS = Object.keys(HOVERED) as (keyof typeof HOVERED)[];

export function ButtonsSection() {
  return (
    <div className="grid gap-8">
      <Specimen title="Variants: default, hover, focus, disabled, loading">
        <div className="grid gap-4">
          {VARIANTS.map((variant) => (
            <Row key={variant}>
              <Button variant={variant}>{variant}</Button>
              <Button variant={variant} className={HOVERED[variant]}>
                Hover
              </Button>
              <Button variant={variant} className={FOCUSED}>
                Focus
              </Button>
              <Button variant={variant} disabled>
                Disabled
              </Button>
              <Button variant={variant} loading>
                Loading
              </Button>
            </Row>
          ))}
        </div>
      </Specimen>
      <Columns>
        <Specimen title="Sizes">
          <Row>
            <Button size="sm">Small</Button>
            <Button size="md">Medium</Button>
            <Button size="lg">Large</Button>
            <Button>
              <Plus aria-hidden />
              With icon
            </Button>
          </Row>
        </Specimen>
        <Specimen title="Icon buttons">
          <Row>
            <IconButton label="Add">
              <Plus aria-hidden />
            </IconButton>
            <IconButton label="Add, outlined" variant="outline">
              <Plus aria-hidden />
            </IconButton>
            <IconButton label="Delete" variant="destructive">
              <Trash2 aria-hidden />
            </IconButton>
            <IconButton label="Delete, unavailable" variant="outline" disabled>
              <Trash2 aria-hidden />
            </IconButton>
            <IconButton label="Adding" variant="outline" loading>
              <Plus aria-hidden />
            </IconButton>
          </Row>
        </Specimen>
      </Columns>
    </div>
  );
}

function HarnessOptions() {
  return (
    <SelectContent>
      <SelectGroup>
        <SelectLabel>Available</SelectLabel>
        <SelectItem value="claude-code">Claude Code</SelectItem>
        <SelectItem value="codex">Codex</SelectItem>
      </SelectGroup>
      <SelectSeparator />
      <SelectGroup>
        <SelectLabel>Not enabled</SelectLabel>
        <SelectItem value="antigravity" disabled>
          Antigravity
        </SelectItem>
      </SelectGroup>
    </SelectContent>
  );
}

export function FormsSection() {
  return (
    <Columns>
      <Specimen title="Input">
        <div className="grid gap-6">
          <Field label="Name" hint="Shown in the session list." required>
            <Input placeholder="Fix the login redirect" />
          </Field>
          <Field label="Focused">
            <Input defaultValue="Keyboard focus" className={FOCUSED} />
          </Field>
          <Field label="Slug" error="Use lowercase letters, digits and hyphens.">
            <Input defaultValue="My Project" />
          </Field>
          <Field label="Region">
            <Input disabled value="Set by your organization" />
          </Field>
        </div>
      </Specimen>
      <Specimen title="Textarea">
        <div className="grid gap-6">
          <Field label="Prompt" hint="Grows as you type.">
            <Textarea autoGrow className="max-h-60" placeholder="Describe the task" />
          </Field>
          <Field label="Instructions" error="Write at least one sentence.">
            <Textarea />
          </Field>
          <Field label="Archived notes">
            <Textarea disabled value="Read only" />
          </Field>
        </div>
      </Specimen>
      <Specimen title="Select">
        <div className="grid gap-6">
          <Field label="Harness">
            <Select defaultValue="claude-code">
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <HarnessOptions />
            </Select>
          </Field>
          <Field label="Harness, nothing chosen" error="Choose a harness.">
            <Select>
              <SelectTrigger>
                <SelectValue placeholder="Choose" />
              </SelectTrigger>
              <HarnessOptions />
            </Select>
          </Field>
          <Field label="Harness, locked">
            <Select disabled defaultValue="codex">
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <HarnessOptions />
            </Select>
          </Field>
        </div>
      </Specimen>
      <div className="grid content-start gap-8">
        <Specimen title="Checkbox">
          <Field layout="inline" label="Unchecked">
            <Checkbox />
          </Field>
          <Field layout="inline" label="Checked">
            <Checkbox defaultChecked />
          </Field>
          <Field layout="inline" label="Partly selected">
            <Checkbox defaultChecked="indeterminate" />
          </Field>
          <Field layout="inline" label="Disabled">
            <Checkbox disabled defaultChecked />
          </Field>
          <Field layout="inline" label="Invalid" error="Accept the terms to continue.">
            <Checkbox />
          </Field>
        </Specimen>
        <Specimen title="Switch">
          <Field layout="inline" label="Off">
            <Switch />
          </Field>
          <Field layout="inline" label="On" hint="Applies to new sessions.">
            <Switch defaultChecked />
          </Field>
          <Field layout="inline" label="Disabled">
            <Switch disabled />
          </Field>
        </Specimen>
      </div>
      <Specimen title="Radio group">
        <Field label="Account mode">
          <RadioGroup defaultValue="organization">
            <RadioGroupItem
              value="organization"
              label="Organization account"
              description="Uses the shared key."
            />
            <RadioGroupItem value="personal" label="Personal account" description="Uses your own login." />
            <RadioGroupItem value="none" label="No account" disabled />
          </RadioGroup>
        </Field>
      </Specimen>
      <Specimen title="Secrets">
        <div className="grid gap-6">
          <Field label="API key" hint="Never shown again.">
            <SecretInput defaultValue="synthetic-key" />
          </Field>
          <Field label="Login file">
            <SecretTextarea defaultValue={'{\n  "synthetic": true\n}'} />
          </Field>
        </div>
      </Specimen>
      <Specimen title="Label">
        <Label htmlFor="gallery-standalone">Standalone label</Label>
        <Input id="gallery-standalone" />
      </Specimen>
    </Columns>
  );
}
