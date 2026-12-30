import type { HarnessKind } from '@yoke/contracts';
import { Bot, Plug } from 'lucide-react';
import { focusComposer } from '../chat/focus.ts';
import { HARNESS_NAMES, harnessProblem, lacksAccount } from '../harnesses/harnesses.ts';
import { ChoiceButton } from '../models/choice-button.tsx';
import { ModelPicker } from '../models/model-picker.tsx';
import { describeAnswering } from '../models/models.ts';
import type { Choices } from './use-choices.ts';

export interface AgentPickerProps {
  choices: Choices;
  disabled: boolean;
  /** The choice was refused. */
  invalid: boolean;
  onConnect: (kind: HarnessKind) => void;
}

/** Who does the work: the harness, the account it signs in with, its model, and how much that thinks. */
export function AgentPicker({ choices, disabled, invalid, onConnect }: AgentPickerProps) {
  const { harnesses, harness, accounts, account, catalogue, model: choice } = choices;
  if (!harness) return null;
  const name = HARNESS_NAMES[harness.kind];
  if (lacksAccount(harness)) {
    return (
      <ChoiceButton
        label="Agent"
        value={`Connect ${name}`}
        icon={Plug}
        chevron={false}
        disabled={disabled}
        onClick={() => {
          onConnect(harness.kind);
        }}
      />
    );
  }
  // Some harnesses have nothing to choose from.
  const view = catalogue && (catalogue.models.length > 0 || catalogue.customAllowed) ? catalogue : null;
  const answering = view && describeAnswering(view, choice);
  return (
    <ModelPicker
      trigger={
        <ChoiceButton
          label="Agent"
          {...(answering
            ? {
                lead: name,
                value: answering.value,
                trail: answering.trail,
                fullValue: `${name}, model ${answering.spoken}`,
              }
            : { value: name })}
          hint={account ? `Signs in with ${account.label}` : 'The harness and its model'}
          icon={Bot}
          className="@max-sm:[&>svg]:hidden"
          invalid={invalid}
        />
      }
      disabled={disabled}
      view={view}
      choice={choice}
      onChange={(change) => {
        choices.pickForHarness(harness.kind, change);
      }}
      harness={{
        value: harness.kind,
        options: harnesses.map((item) => ({
          value: item.kind,
          label: HARNESS_NAMES[item.kind],
          needsAccount: lacksAccount(item),
          problem: lacksAccount(item) ? null : harnessProblem(item),
        })),
        onSelect: (kind) => {
          const chosen = harnesses.find((item) => item.kind === kind);
          if (!chosen) return;
          if (lacksAccount(chosen)) onConnect(chosen.kind);
          else choices.pick({ harness: chosen.kind });
        },
      }}
      account={
        account
          ? {
              value: account.value,
              options: accounts,
              onSelect: (chosen) => {
                choices.pickForHarness(harness.kind, { account: chosen });
              },
            }
          : undefined
      }
      focusAfterwards={focusComposer}
    />
  );
}
