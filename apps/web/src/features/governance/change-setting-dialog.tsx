import type { SettingChange, SettingsPreview, SettingView } from '@yoke/contracts';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  RadioGroup,
  RadioGroupItem,
  Switch,
  toast,
} from '@yoke/ui';
import { useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import type { SettingsPlace } from '../../api/governance.ts';
import { usePreviewSettings, useUpdateSettings } from '../../api/governance-queries.ts';
import { useOrg } from '../shell/org-context.ts';
import { PreviewResult } from './preview-result.tsx';
import { changeOf, type DraftProblems, draftOf, rejectedField, type SettingDraft } from './setting-draft.ts';
import { NumberField, OptionsField, ValueField } from './setting-fields.tsx';
import {
  boundAt,
  describeRejection,
  formatCap,
  formatValue,
  listScopes,
  type Names,
  scopesBelow,
  whose,
} from './setting-text.ts';

export interface ChangeSettingDialogProps {
  setting: SettingView;
  place: SettingsPlace;
  names: Names;
  onClose: () => void;
}

/** First what it should be, then what that does, and only then is it saved. Open while rendered. */
export function ChangeSettingDialog({ setting, place, names, onClose }: ChangeSettingDialogProps) {
  const { slug } = useOrg();
  const [draft, setDraft] = useState(() => draftOf(setting));
  const [problems, setProblems] = useState<DraftProblems & { form?: string }>({});
  const [checked, setChecked] = useState<{ change: SettingChange; preview: SettingsPreview } | null>(null);
  const preview = usePreviewSettings(slug, place);
  const update = useUpdateSettings(slug, place);

  const check = () => {
    const { change, problems: found } = changeOf(setting, draft);
    if (change === null) {
      const broken = found.value !== undefined || found.cap !== undefined;
      setProblems(broken ? found : { form: 'Nothing is different yet.' });
      return;
    }
    setProblems({});
    preview.mutate([change], {
      onSuccess: (result) => {
        const [refused] = result.rejections;
        if (!refused) {
          setChecked({ change, preview: result });
          return;
        }
        const text = describeRejection(refused, setting, names);
        setProblems({ [rejectedField(change, refused) ?? 'form']: text });
      },
    });
  };
  const save = () => {
    if (!checked) return;
    update.mutate([checked.change], {
      onSuccess: () => {
        toast({ variant: 'success', title: `${setting.title} was changed` });
        onClose();
      },
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className={setting.type === 'prices' ? 'sm:max-w-3xl' : undefined}>
        <DialogHeader>
          <DialogTitle>{checked ? `Save ${setting.title}?` : setting.title}</DialogTitle>
          <DialogDescription>{checked ? 'This is what changes.' : setting.description}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid grid-cols-1 gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (checked) save();
            else check();
          }}
        >
          {checked ? (
            <>
              <PreviewResult preview={checked.preview} settings={[setting]} names={names} />
              {update.isError && <Failure title="It was not saved" error={update.error} />}
              <DialogFooter>
                <Button
                  key="back"
                  variant="outline"
                  onClick={() => {
                    update.reset();
                    setChecked(null);
                  }}
                >
                  Back
                </Button>
                <Button key="save" type="submit" loading={update.isPending}>
                  Save
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DraftFields
                setting={setting}
                place={place}
                names={names}
                draft={draft}
                problems={problems}
                onChange={setDraft}
              />
              {problems.form && <Alert variant="destructive" title={problems.form} />}
              {preview.isError && <Failure title="It could not be checked" error={preview.error} />}
              <DialogFooter>
                <Button key="cancel" variant="outline" onClick={onClose}>
                  Cancel
                </Button>
                <Button key="preview" type="submit" loading={preview.isPending}>
                  Preview
                </Button>
              </DialogFooter>
            </>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}

const Failure = ({ title, error }: { title: string; error: unknown }) => (
  <Alert variant="destructive" title={title}>
    {errorMessage(error)}
  </Alert>
);

interface DraftFieldsProps extends Omit<ChangeSettingDialogProps, 'onClose'> {
  draft: SettingDraft;
  problems: DraftProblems;
  onChange: (draft: SettingDraft) => void;
}

function DraftFields({ setting, place, names, draft, problems, onChange }: DraftFieldsProps) {
  const { inherited, lockable, capKind } = setting;
  const { scope } = place;
  const bound = boundAt(setting, scope);
  const below = scopesBelow(setting, scope);
  const affected = listScopes(below);
  const inheritedValue = formatValue(setting, inherited.value, names);
  return (
    <>
      <RadioGroup
        aria-label="Where the value comes from"
        value={draft.own ? 'own' : 'inherit'}
        onValueChange={(value) => {
          onChange({ ...draft, own: value === 'own' });
        }}
      >
        <RadioGroupItem
          value="inherit"
          label={
            scope === 'platform'
              ? `Built-in default: ${inheritedValue}`
              : `Same as ${whose(inherited.source)}: ${inheritedValue}`
          }
        />
        <RadioGroupItem value="own" label="Set it here" />
      </RadioGroup>
      {draft.own && (
        <div className="grid gap-3">
          {bound !== undefined && inherited.cappedBy && (
            <p className="text-xs text-muted-foreground">
              Limited by {whose(inherited.cappedBy)}: {formatCap(setting, bound, names)}.
            </p>
          )}
          <ValueField
            setting={setting}
            draft={draft.value}
            names={names}
            bound={bound}
            error={problems.value}
            onChange={(value) => {
              onChange({ ...draft, value });
            }}
          />
        </div>
      )}
      {below.length > 0 && (lockable || capKind) && (
        <div className="grid gap-4 border-t border-border pt-5">
          {lockable && (
            <Field
              label={`Lock it for ${affected}`}
              hint="They get this value and cannot change it."
              layout="inline"
            >
              <Switch
                checked={draft.locked}
                onCheckedChange={(locked) => {
                  onChange({ ...draft, locked });
                }}
              />
            </Field>
          )}
          {capKind && (
            <Field label={`Limit what ${affected} can choose`} layout="inline">
              <Checkbox
                checked={draft.capped}
                onCheckedChange={(checked) => {
                  onChange({ ...draft, capped: checked === true });
                }}
              />
            </Field>
          )}
          {draft.capped && capKind === 'max' && (
            <NumberField
              label="Highest value"
              setting={setting}
              draft={draft.capNumber}
              bound={bound}
              error={problems.cap}
              onChange={(capNumber) => {
                onChange({ ...draft, capNumber });
              }}
            />
          )}
          {draft.capped && capKind === 'choices' && (
            <OptionsField
              setting={setting}
              legend="Possible values"
              options={setting.options ?? []}
              selected={draft.capChoices}
              names={names}
              bound={bound}
              error={problems.cap}
              onChange={(capChoices) => {
                onChange({ ...draft, capChoices });
              }}
            />
          )}
        </div>
      )}
    </>
  );
}
