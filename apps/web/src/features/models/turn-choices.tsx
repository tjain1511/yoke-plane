import type { HarnessModelsView, ModelChoice, PermissionMode } from '@yoke/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@yoke/ui';
import { Cpu, Hand, ListChecks, type LucideIcon, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { ChoiceButton } from './choice-button.tsx';
import { ModelPicker } from './model-picker.tsx';
import { describeAnswering } from './models.ts';
import { describeMode, MODE_NAMES, type Modes } from './modes.ts';

const MODE_ICONS: Record<PermissionMode, LucideIcon> = { auto: Zap, ask: Hand, plan: ListChecks };

function Choice({ value, title, text, disabled = false }: ChoiceProps) {
  return (
    <DropdownMenuRadioItem value={value} disabled={disabled} textValue={title}>
      <span className="grid min-w-0 gap-0.5">
        <span className="truncate">{title}</span>
        {text && <span className="text-xs text-muted-foreground">{text}</span>}
      </span>
    </DropdownMenuRadioItem>
  );
}
interface ChoiceProps {
  value: string;
  title: string;
  text?: ReactNode;
  disabled?: boolean;
}

const contentClassName = 'w-80 max-w-[calc(100vw-1rem)]';

interface MenuProps<Value> {
  onChange: (value: Value) => void;
  disabled?: boolean;
  /** Said above the choices, for example from when on they apply. */
  note?: string | undefined;
  /** The choice was refused. */
  invalid?: boolean;
}

/** Which model answers, and how much it thinks. Nothing for a harness without a choice. */
export function ModelMenu({
  view,
  choice,
  onChange,
  disabled = false,
  note,
  invalid = false,
}: MenuProps<ModelChoice> & { view: HarnessModelsView; choice: ModelChoice }) {
  if (view.models.length === 0 && !view.customAllowed) return null;
  const { value, trail, spoken } = describeAnswering(view, choice);
  return (
    <ModelPicker
      trigger={
        <ChoiceButton
          label="Model"
          value={value}
          trail={trail}
          fullValue={spoken}
          icon={Cpu}
          invalid={invalid}
        />
      }
      view={view}
      choice={choice}
      disabled={disabled}
      note={note}
      onChange={onChange}
    />
  );
}

/** What the agent may do without asking. */
export function ModeMenu({
  view,
  mode,
  onChange,
  disabled = false,
  note,
  invalid = false,
}: MenuProps<PermissionMode> & { view: Modes; mode: PermissionMode | null }) {
  const current = mode ?? view.defaultMode;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <ChoiceButton
          label="Permission mode"
          value={MODE_NAMES[current]}
          icon={MODE_ICONS[current]}
          invalid={invalid}
          // One word, which says nothing when it is cut. The name of a model gives way instead.
          className="shrink-0"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className={contentClassName}>
        <DropdownMenuLabel>Permission mode</DropdownMenuLabel>
        {note && <p className="px-2 pb-1.5 text-xs text-muted-foreground">{note}</p>}
        <DropdownMenuRadioGroup
          aria-label="Permission mode"
          value={current}
          onValueChange={(value) => {
            onChange(value as PermissionMode);
          }}
        >
          {view.modes.map((item) => (
            <Choice
              key={item.mode}
              value={item.mode}
              title={MODE_NAMES[item.mode]}
              text={item.allowed ? describeMode(item.mode, view) : item.reason}
              disabled={!item.allowed}
            />
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
