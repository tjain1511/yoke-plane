import { AssistantRuntimeProvider } from '@assistant-ui/react';
import type { CreateSession, HarnessKind, Session, SessionRepositoryInput } from '@yoke/contracts';
import { Link, useNavigate } from '@tanstack/react-router';
import { Alert, Button, cn, Dialog, DialogContent, Skeleton } from '@yoke/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { errorMessage } from '../../api/api-error.ts';
import { usePlugins } from '../../api/plugins-queries.ts';
import { useCreateSession } from '../../api/queries.ts';
import { useDocumentTitle } from '../../lib/use-document-title.ts';
import { useIdempotencyKey } from '../../lib/use-idempotency-key.ts';
import { chosenAccount } from '../automation/account-pools.ts';
import { previewOf } from '../attachments/image-drafts.ts';
import { useComposerImages } from '../attachments/use-composer-images.ts';
import { Composer } from '../chat/composer.tsx';
import { commandsOf } from '../chat/directives.ts';
import { newChatDraft, type Outgoing, readDraft, rememberFirstMessage, writeDraft } from '../chat/drafts.ts';
import { focusComposer } from '../chat/focus.ts';
import { UserContent } from '../chat/messages.tsx';
import { useChatRuntime } from '../chat/runtime.ts';
import { TurnStatusLine } from '../chat/turn-status.tsx';
import { HARNESS_NAMES } from '../harnesses/harnesses.ts';
import { ModeMenu } from '../models/turn-choices.tsx';
import { NewProject } from '../sessions/new-project.tsx';
import { NewAccountDialog } from '../settings/harness-account-dialogs.tsx';
import { NoPermission } from '../shell/no-permission.tsx';
import { defaultSkills, fitsProject } from '../skills/skills.ts';
import { useOrg } from '../shell/org-context.ts';
import { LimitIndicator } from '../usage/account-limits.tsx';
import { AgentPicker } from './agent-picker.tsx';
import { ChoiceRow, ChoiceRowSkeleton } from './choice-row.tsx';
import { explainRefusal, type Refusal } from './refusals.ts';
import { type Choices, useChoices } from './use-choices.ts';

export function NewChatPage() {
  useDocumentTitle('New chat');
  const { access } = useOrg();
  if (access.createSessions) return <NewChat />;
  return (
    <div className="flex flex-1 items-center justify-center p-gutter">
      <NoPermission need="the member role to start a session" />
    </div>
  );
}

type OpenDialog = { type: 'project' } | { type: 'account'; harness: HarnessKind };

function NewChat() {
  const { slug, access } = useOrg();
  const navigate = useNavigate();
  const create = useCreateSession(slug);
  const idempotencyKey = useIdempotencyKey();
  const choices = useChoices();
  const { settled, failed, missing, harness, provider, project, catalogue, permissionMode } = choices;
  const [connectorIds, setConnectorIds] = useState<string[]>([]);
  /** Null until somebody chooses: the session then has those that are on by default. */
  const [skillIds, setSkillIds] = useState<string[] | null>(null);
  const [pluginIds, setPluginIds] = useState<string[] | null>(null);
  const [secretBindingIds, setSecretBindingIds] = useState<string[]>([]);
  const [leftOutSecretBindingIds, setLeftOutSecretBindingIds] = useState<string[]>([]);
  const [repositories, setRepositories] = useState<SessionRepositoryInput[]>([]);
  const [sending, setSending] = useState<Outgoing | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const started = useRef<Outgoing | null>(null);
  const onPage = useIsMounted();
  const draftKey = newChatDraft(slug);
  const plugins = usePlugins(slug, { enabled: access.usePlugins }).data?.items;
  const commands = useMemo(() => {
    const fitting = (plugins ?? []).filter((plugin) => fitsProject(plugin, project?.id));
    const chosen = pluginIds ?? defaultSkills(fitting, project?.id);
    return commandsOf(fitting.filter(({ id }) => chosen.includes(id)));
  }, [plugins, pluginIds, project?.id]);

  const images = useComposerImages({
    ...{ draftKey, org: slug, projectId: project?.id, view: catalogue ?? undefined },
    model: choices.model.model,
  });

  const runtime = useChatRuntime({
    items: [],
    isRunning: sending !== null,
    isDisabled: false,
    onSend: (body) => {
      setRefusal(null);
      setSending({ body, attachments: images.take() });
    },
  });

  /** Puts the text back where it was written, before anything that was typed since. */
  const giveBack = ({ body, attachments }: Outgoing) => {
    setSending(null);
    images.giveBack(attachments);
    const { composer } = runtime.thread;
    composer.setText([body, composer.getState().text].filter(Boolean).join('\n\n'));
    focusComposer();
  };

  const solve = () => {
    if (missing === 'account' && harness) setDialog({ type: 'account', harness: harness.kind });
    if (missing === 'project' && access.manageProjects) setDialog({ type: 'project' });
  };

  const start = async (message: Outgoing, input: CreateSession) => {
    let session: Session;
    try {
      session = await create.mutateAsync({ input, idempotencyKey: idempotencyKey(input) });
    } catch (error) {
      if (onPage.current) {
        setRefusal(
          explainRefusal(error, [
            ...(input.secretBindingIds ?? []),
            ...(input.leftOutSecretBindingIds ?? []),
          ]),
        );
        giveBack(message);
      } else {
        if (readDraft(draftKey) === '') writeDraft(draftKey, message.body);
        images.giveBack(message.attachments);
      }
      return;
    }
    // Whoever has left meanwhile finds the session in the list.
    if (!onPage.current) return;
    rememberFirstMessage(session.id, message);
    // What was typed while the session was created belongs to it.
    writeDraft(session.id, runtime.thread.composer.getState().text);
    images.moveTo(session.id);
    runtime.thread.composer.setText('');
    await navigate({
      to: '/o/$orgSlug/sessions/$sessionId',
      params: { orgSlug: slug, sessionId: session.id },
      replace: true,
    });
  };

  // A message can be sent before everything is loaded. It waits here until the choices are known.
  useEffect(() => {
    if (!sending || started.current === sending || !(settled || failed.length > 0)) return;
    started.current = sending;
    queueMicrotask(() => {
      if (project && harness && provider && missing === null) {
        void start(
          sending,
          toInput(
            sending,
            choices,
            { project, harness, provider },
            {
              ...{ connectorIds, skillIds, pluginIds, repositories },
              ...{ secretBindingIds, leftOutSecretBindingIds },
            },
          ),
        );
      } else {
        giveBack(sending);
        solve();
      }
    });
  });

  /** A refusal is about the choices as they were. */
  const picking: Choices = {
    ...choices,
    pick: (change) => {
      setRefusal(null);
      choices.pick(change);
      // Other secrets, skills and plugins are offered in another project.
      if (change.projectId) {
        setSecretBindingIds([]);
        setLeftOutSecretBindingIds([]);
        setSkillIds(null);
        setPluginIds(null);
      }
    },
    pickForHarness: (kind, change) => {
      setRefusal(null);
      choices.pickForHarness(kind, change);
    },
  };
  const refused = refusal?.choice ?? null;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {/* One tree for writing and for sending, so that the composer keeps its focus and its text. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className={cn('flex flex-1 flex-col', sending === null && 'justify-end')}>
          {sending === null ? (
            <div className="mx-auto grid w-full max-w-3xl gap-4 px-gutter pt-6 pb-5">
              <h1 className="text-center text-2xl font-semibold tracking-tight text-balance">
                What should the agent do?
              </h1>
              <Obstacle choices={choices} />
              {refusal && (
                <Alert
                  variant="destructive"
                  title="The session was not started"
                  action={
                    refusal.needsAccount === 'git' ? (
                      <Button asChild size="sm" variant="outline">
                        <Link to="/o/$orgSlug/settings/git" params={{ orgSlug: slug }}>
                          Git accounts
                        </Link>
                      </Button>
                    ) : refusal.needsAccount === 'harness' && harness ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setDialog({ type: 'account', harness: harness.kind });
                        }}
                      >
                        Connect {HARNESS_NAMES[harness.kind]}
                      </Button>
                    ) : null
                  }
                >
                  {refusal.message}
                </Alert>
              )}
            </div>
          ) : (
            <Starting message={sending} />
          )}
        </div>
        <Composer
          draftKey={draftKey}
          images={images}
          autoFocus
          disabledReason={null}
          isSending={sending !== null}
          onStop={null}
          stopping={false}
          suggestDirectives={harness?.kind === 'fake'}
          commands={commands}
          maySend={() => {
            if (failed.length > 0) return false;
            if (!settled || missing === null) return true;
            solve();
            return false;
          }}
          choices={
            !settled ? (
              <Skeleton className="mx-2 w-36" />
            ) : (
              <>
                <AgentPicker
                  choices={picking}
                  invalid={refused === 'agent'}
                  disabled={sending !== null}
                  onConnect={(kind) => {
                    setDialog({ type: 'account', harness: kind });
                  }}
                />
                {catalogue && (
                  <ModeMenu
                    view={catalogue}
                    mode={permissionMode}
                    invalid={refused === 'mode'}
                    disabled={sending !== null}
                    onChange={(mode) => {
                      picking.pick({ permissionMode: mode });
                    }}
                  />
                )}
                <LimitIndicator accountId={choices.accountId} />
              </>
            )
          }
          options={
            sending !== null ? null : !settled ? (
              <ChoiceRowSkeleton />
            ) : (
              <ChoiceRow
                choices={picking}
                repositories={repositories}
                onRepositoriesChange={(chosen) => {
                  setRefusal(null);
                  setRepositories(chosen);
                }}
                connectorIds={connectorIds}
                onConnectorsChange={(chosen) => {
                  setRefusal(null);
                  setConnectorIds(chosen);
                }}
                skillIds={skillIds}
                onSkillsChange={(chosen) => {
                  setRefusal(null);
                  setSkillIds(chosen);
                }}
                pluginIds={pluginIds}
                onPluginsChange={(chosen) => {
                  setRefusal(null);
                  setPluginIds(chosen);
                }}
                secretBindingIds={secretBindingIds}
                onSecretsChange={(chosen) => {
                  setRefusal(null);
                  setSecretBindingIds(chosen);
                }}
                leftOutSecretBindingIds={leftOutSecretBindingIds}
                onLeaveSecretsOut={(leftOut) => {
                  setRefusal(null);
                  setLeftOutSecretBindingIds(leftOut);
                }}
                refused={refused}
                onCreateProject={
                  access.manageProjects
                    ? () => {
                        setDialog({ type: 'project' });
                      }
                    : undefined
                }
              />
            )
          }
        />
        {/* Below the composer, until the message is sent: then it glides to where it is in a session. */}
        <div
          aria-hidden
          className={cn('basis-0 transition-[flex-grow]', sending === null ? 'grow-[1.25]' : 'grow-0')}
        />
      </div>
      <Dialog
        open={dialog?.type === 'project'}
        onOpenChange={() => {
          setDialog(null);
        }}
      >
        <DialogContent onCloseAutoFocus={backToComposer}>
          <NewProject
            onDone={(projectId) => {
              if (projectId) picking.pick({ projectId });
              setDialog(null);
            }}
          />
        </DialogContent>
      </Dialog>
      {dialog?.type === 'account' && (
        <NewAccountDialog
          harness={dialog.harness}
          onAdded={(account) => {
            picking.pickForHarness(account.harness, { account: account.id });
          }}
          onClose={() => {
            setDialog(null);
          }}
          onCloseAutoFocus={backToComposer}
        />
      )}
    </AssistantRuntimeProvider>
  );
}

const backToComposer = (event: Event) => {
  event.preventDefault();
  focusComposer();
};

function useIsMounted() {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

/** As the API names a session without a title. */
function titleOf({ body, attachments }: Outgoing): string {
  const [line = ''] = body.trim().split('\n');
  return line === '' ? (attachments[0]?.name ?? '') : line;
}

function toInput(
  { body, attachments }: Outgoing,
  { model: { model, reasoningEffort }, permissionMode, account }: Choices,
  {
    project,
    harness,
    provider,
  }: { [Name in 'project' | 'harness' | 'provider']: NonNullable<Choices[Name]> },
  {
    connectorIds,
    skillIds,
    pluginIds,
    secretBindingIds,
    leftOutSecretBindingIds,
    repositories,
  }: {
    connectorIds: string[];
    skillIds: string[] | null;
    pluginIds: string[] | null;
    secretBindingIds: string[];
    leftOutSecretBindingIds: string[];
    repositories: SessionRepositoryInput[];
  },
): CreateSession {
  return {
    projectId: project.id,
    harness: harness.kind,
    providerProfileId: provider.id,
    ...(account && chosenAccount(account.value)),
    ...(model !== null && { model }),
    ...(reasoningEffort !== null && { reasoningEffort }),
    ...(permissionMode !== null && { permissionMode }),
    ...(repositories.length > 0 && { repositories }),
    ...(connectorIds.length > 0 && { connectorIds }),
    ...(skillIds !== null && { skillIds }),
    ...(pluginIds !== null && { pluginIds }),
    ...(secretBindingIds.length > 0 && { secretBindingIds }),
    ...(leftOutSecretBindingIds.length > 0 && { leftOutSecretBindingIds }),
    ...(body !== '' && { firstMessage: body }),
    ...(attachments.length > 0 && { attachmentIds: attachments.map(({ id }) => id) }),
  };
}

/** The conversation as it is about to look, while the server creates it. */
function Starting({ message }: { message: Outgoing }) {
  return (
    <>
      {/* On a phone the bar above stays until the one of the session takes its place. */}
      <header className="grid shrink-0 gap-2 border-b border-border px-gutter py-3 max-md:sr-only">
        <h1 className="flex h-8 min-w-0 items-center pl-8 text-base font-semibold">
          <span className="truncate">{titleOf(message)}</span>
        </h1>
        <p className="text-xs text-muted-foreground">Starting the session</p>
      </header>
      <div className="mx-auto grid w-full max-w-3xl animate-rise-in gap-6 px-gutter py-6">
        <div className="flex flex-col items-end gap-1.5">
          <UserContent message={message} srcOf={previewOf} />
        </div>
        <TurnStatusLine status="queued" machine={null} />
      </div>
    </>
  );
}

/** What the person cannot solve with a control of the composer. */
function Obstacle({ choices: { settled, failed, missing, offered, harness } }: { choices: Choices }) {
  const { slug, access } = useOrg();
  if (failed.length > 0) {
    return (
      <Alert
        variant="destructive"
        title="What a session can use could not be loaded"
        action={
          <Button
            size="sm"
            variant="outline"
            loading={failed.some(({ isFetching }) => isFetching)}
            onClick={() => {
              for (const query of failed) void query.refetch();
            }}
          >
            Try again
          </Button>
        }
      >
        {errorMessage(failed[0]?.error)}
      </Alert>
    );
  }
  if (!settled) return null;
  if (missing === 'project' && !access.manageProjects) {
    return (
      <Alert title="There is no project yet">
        Every session belongs to a project. Ask an administrator to create one.
      </Alert>
    );
  }
  if (missing === 'harness') {
    return (
      <Alert variant="warning" title="No harness is enabled">
        A session needs one to run its agent. Ask whoever runs this installation to enable one.
      </Alert>
    );
  }
  if (missing !== 'provider') return null;
  const none = offered.length === 0;
  return (
    <Alert
      variant="warning"
      title={
        none || !harness
          ? 'No compute provider is enabled'
          : `No compute provider can run ${HARNESS_NAMES[harness.kind]}`
      }
      action={
        access.manageProviders && (
          <Button asChild size="sm" variant="outline">
            <Link to="/o/$orgSlug/settings/providers" params={{ orgSlug: slug }}>
              Compute providers
            </Link>
          </Button>
        )
      }
    >
      A session needs one to start its machine.
      {!none && ' Choose another harness, or one that has it.'}
      {!access.manageProviders && ' Ask an administrator to enable one.'}
    </Alert>
  );
}
