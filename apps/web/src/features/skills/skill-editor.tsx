import type { SkillContent, SkillFile } from '@yoke/contracts';
import {
  Alert,
  Button,
  Checkbox,
  Field,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@yoke/ui';
import { FilePlus, Trash2 } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Markdown } from '../chat/markdown.tsx';
import { bytesOf, readFiles, sizeText } from './skills.ts';

export const EMPTY_CONTENT: SkillContent = { description: '', whenToUse: '', instructions: '', files: [] };

export type ContentProblems = Partial<Record<keyof SkillContent, string>>;

export interface SkillEditorProps {
  value: SkillContent;
  problems: ContentProblems;
  onChange: (change: Partial<SkillContent>) => void;
}

/** Everything that a version of a skill consists of. */
export function SkillEditor({ value, problems, onChange }: SkillEditorProps) {
  const { description, whenToUse, instructions, files } = value;
  return (
    <>
      <Field
        label="Description"
        required
        hint="What it does, in one line. The agent always sees this and decides with it whether to open the skill."
        error={problems.description}
      >
        <Input
          autoComplete="off"
          value={description}
          placeholder="Reviews a change the way this team does."
          onChange={(event) => {
            onChange({ description: event.target.value });
          }}
        />
      </Field>
      <Field
        label="When to use it"
        hint="Optional. The agent sees it after the description."
        error={problems.whenToUse}
      >
        <Input
          autoComplete="off"
          value={whenToUse}
          placeholder="Use when somebody asks for a review."
          onChange={(event) => {
            onChange({ whenToUse: event.target.value });
          }}
        />
      </Field>
      <Tabs defaultValue="write">
        <TabsList aria-label="Instructions">
          <TabsTrigger value="write">Write</TabsTrigger>
          <TabsTrigger value="preview">Preview</TabsTrigger>
        </TabsList>
        <TabsContent value="write">
          <Field
            label="Instructions"
            required
            hint="Markdown. Everybody who can use the skill can read it, so put no password or key in it."
            error={problems.instructions}
          >
            <Textarea
              rows={14}
              spellCheck={false}
              className="font-mono text-sm"
              value={instructions}
              onChange={(event) => {
                onChange({ instructions: event.target.value });
              }}
            />
          </Field>
        </TabsContent>
        <TabsContent value="preview">
          <InstructionsView text={instructions} />
        </TabsContent>
      </Tabs>
      <FilesField
        files={files}
        problem={problems.files}
        onChange={(next) => {
          onChange({ files: next });
        }}
      />
    </>
  );
}

export const InstructionsView = ({ text }: { text: string }) =>
  text.trim() === '' ? (
    <p className="text-sm text-muted-foreground">There is nothing to show yet.</p>
  ) : (
    <div className="grid max-h-[32rem] min-w-0 gap-3 overflow-y-auto rounded-lg border border-border p-4 text-sm leading-relaxed wrap-anywhere">
      <Markdown text={text} />
    </div>
  );

function FilesField({
  files,
  problem,
  onChange,
}: {
  files: SkillFile[];
  problem: string | undefined;
  onChange: (files: SkillFile[]) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [unreadable, setUnreadable] = useState(false);
  const add = async (chosen: FileList | null) => {
    try {
      const added = await readFiles(chosen ?? []);
      setUnreadable(false);
      const replaced = new Set(added.map(({ path }) => path));
      onChange([...files.filter(({ path }) => !replaced.has(path)), ...added]);
    } catch {
      setUnreadable(true);
    }
  };
  return (
    <div role="group" aria-labelledby={titleId} className="grid justify-items-start gap-2">
      <p id={titleId} className="text-sm leading-none font-medium">
        Files
      </p>
      <p className="text-xs text-muted-foreground">
        Optional templates and scripts that the instructions name. The agent runs a script with the rights of
        the session, and asks first where the session asks.
      </p>
      {files.length > 0 && (
        <ul aria-label="Files" className="grid w-full gap-1">
          {files.map((file, index) => {
            const { path, executable } = file;
            return (
              <li key={path} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="min-w-0 flex-1 font-mono text-xs wrap-anywhere">{path}</span>
                <span className="text-xs text-muted-foreground">{sizeText(bytesOf(file).length)}</span>
                <label className="flex items-center gap-1.5 text-xs">
                  <Checkbox
                    aria-label={`${path} can be run`}
                    checked={executable}
                    onCheckedChange={(checked) => {
                      onChange(files.with(index, { ...file, executable: checked === true }));
                    }}
                  />
                  Can be run
                </label>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove ${path}`}
                  onClick={() => {
                    onChange(files.filter((other) => other !== file));
                  }}
                >
                  <Trash2 aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {(problem ?? unreadable) && (
        <Alert variant="destructive" title="The files cannot be used">
          {problem ?? 'They could not be read.'}
        </Alert>
      )}
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Choose files"
        onChange={(event) => {
          const { files: chosen } = event.target;
          void add(chosen).finally(() => {
            // The same file can be chosen again after it was changed.
            if (input.current) input.current.value = '';
          });
        }}
      />
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          input.current?.click();
        }}
      >
        <FilePlus aria-hidden />
        Add files
      </Button>
    </div>
  );
}
