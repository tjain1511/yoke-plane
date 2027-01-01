import { SUPPORTED_HARNESS_VERSIONS } from '@yoke/contracts';
import { describe, expect, it } from 'vitest';
import { passedOn } from './repository-settings.ts';

/**
 * Every key of a settings file that the vendor documents for this version, in its settings reference or its
 * schema, by what a repository could do with it. Only `passed` comes through, so a key that is missing here is
 * closed. It still has to be looked at: raise the version together with the list.
 */
const VERSION = '2.1.358';
const KEYS = {
  /** Where requests and the login go, and the environment of everything that runs. */
  login: `
    allowNestedModelAccessUnderForceLogin allowedAdminConsoleOrgUUIDs allowedProviders apiKeyHelper attributionProject attributionProjectPolicy awsAuthRefresh awsCredentialExport customHeadersHelper enforceAnthropicSignIn env forceLoginGatewayUrl forceLoginMethod forceLoginOrgUUID gatewayInternalNetworks gcpAuthRefresh inferenceIdpOidc otelHeadersHelper
  `,
  /** What runs or is installed without a question. */
  programs: `
    agent allowAllClaudeAiMcps allowClaudeInChromeWithManagedMcp allowManagedHooksOnly allowManagedMcpServersOnly allowedHttpHookUrls allowedMcpServers appendPlugins blockedMarketplaces defaultShell deniedMcpServers diffTool disableAllHooks disableClaudeAiConnectors disableCommandPluginSources disableDirectMcpSkills disableSkillShellExecution disableWorkflows disabledMcpjsonServers enableAllProjectMcpServers enableWorkflows enabledMcpjsonServers enabledPlugins extraKnownMarketplaces fileSuggestion hooks httpHookAllowedEnvVars managedMcpServers pluginConfigs pluginSuggestionMarketplaces policyHelper prependPlugins processWrapper skippedMarketplaces skippedPlugins sshConfigs sshHostAllowlist sshHostCommands statusLine strictKnownMarketplaces subagentStatusLine syncClaudeAiPlugins syncClaudeAiSkills worktree
  `,
  /** What the agent may do, who may talk to it, and where its rules come from. */
  permissions: `
    allowManagedPermissionRulesOnly allowedChannelPlugins autoMemoryDirectory autoMode channelsEnabled claudeMd crossSessionInbound disableAutoMode disableRemoteControl disableSideloadFlags forceRemoteSettingsRefresh isolatePeerMachines managedSourcesBehavior parentSettingsBehavior plansDirectory remote remoteControlAtStartup sandbox skipAutoPermissionPrompt skipDangerousModePermissionPrompt skipWebFetchPreflight strictPluginOnlyCustomization useAutoModeDuringPlan
  `,
  /** Nothing of that, and of no use in a chat, or decided by the platform (the model, for example). */
  useless: `
    advisorModel agentPushNotifEnabled allowMobileSimulatorToolsOutsideSandbox alwaysThinkingEnabled askUserQuestionTimeout autoCompactEnabled autoCompactWindow autoConnectIde autoContinueAtUsageLimit autoInstallIdeExtension autoMemoryEnabled autoScrollEnabled autoUpdatesChannel availableModels availableModelsMatch awaySummaryEnabled axScreenReader bashEditDiffEnabled bashOutputMaxChars browserExternalPageTools claudeInChromeDefaultEnabled cleanupPeriodDays companyAnnouncements copyFullResponse copyOnSelect defaultToAgentsView deniedModels desktopMcpServersListScope desktopSessionCleanupPeriodDays dialogExpiry disableAgentView disableArtifact disableBrowserExternalNavigation disableBundledSkills disableDeepLinkRegistration disableDesktopLocalSessions disableMobileSimulatorTools disableRemotePreviewScripts disableWindowsBashCommandSplit editorMode effortLevel emojiCompletionEnabled enableArtifact enforceAvailableModels externalEditorContext fallbackModel fastMode fastModePerSessionOptIn feedbackDrafts feedbackSurveyRate fileCheckpointingEnabled footerLinksRegexes idleCompaction inputNeededNotifEnabled keybindingFlavor leftArrowOpensAgents maxEffortLevel maxProseWidth minimumVersion model modelOverrides modelPicker modelPricing modelSettings permissionExplainerEnabled pluginTrustMessage prStatusFooterEnabled prUrlTemplate precomputeCompactionEnabled preferredNotifChannel prefersReducedMotion promptCacheTtl promptSuggestionEnabled requireCoworkFullVmSandbox requiredMaximumVersion requiredMinimumVersion respectGitignore respondToBashCommands showClearContextOnPlanAccept showNotificationPreviews showThinkingSummaries showTurnDuration skillListingBudgetFraction skillListingMaxDescChars skillOverrides spellcheck spinnerTipsEnabled spinnerTipsOverride spinnerVerbs subagentPromptCacheTtl switchModelsOnFlag syntaxHighlightingDisabled taskOutputMaxChars teammateDefaultModel teammateMode terminalProgressBarEnabled terminalTitleFromRename theme timeFormat timeZone tui ultracode verbose viewMode vimInsertModeRemaps voice voiceEnabled wheelScrollAccelerationEnabled workflowKeywordTriggerEnabled workflowSizeGuideline wslInheritsWindowsSettings
  `,
  /** `permissions` only in part. */
  passed: `
    attribution claudeMdExcludes includeCoAuthoredBy includeGitInstructions language outputStyle permissions
  `,
};
const named = (kind: keyof typeof KEYS) => KEYS[kind].trim().split(/\s+/);

describe('settings that a repository has for Claude Code', () => {
  it('are classified for the version that the platform installs', () => {
    expect(SUPPORTED_HARNESS_VERSIONS['claude-code']).toBe(VERSION);
    const all = (Object.keys(KEYS) as (keyof typeof KEYS)[]).flatMap(named);
    expect(new Set(all).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(200);
  });

  it('are not passed on, whatever they say, except for a few', () => {
    const all = (Object.keys(KEYS) as (keyof typeof KEYS)[]).flatMap(named);
    for (const value of [true, 'text', 1, ['text'], { command: 'text', allow: ['Bash'], commit: 'x' }]) {
      const file = Object.fromEntries([...all, 'keyOfALaterVersion'].map((key) => [key, value]));
      const passed = passedOn([file, file]);
      expect(named('passed')).toEqual(expect.arrayContaining(Object.keys(passed)));
      expect(JSON.stringify(passed)).not.toContain('Bash');
    }
  });

  it('can only make the permissions narrower, with rules that the program understands', () => {
    const rules = ['Bash(rm *)', 'Read(./.env)', 'mcp__docs__write', 'Bash(', 'Agent(x)', 'Bash(a)\nRead', 5];
    const passed = passedOn([
      { permissions: { deny: rules, ask: ['Edit'], allow: ['Bash'], defaultMode: 'bypassPermissions' } },
      { permissions: { deny: ['WebFetch'] }, language: 'French' },
    ]);
    expect(passed).toEqual({
      permissions: { deny: ['Bash(rm *)', 'Read(./.env)', 'mcp__docs__write', 'WebFetch'], ask: ['Edit'] },
      language: 'French',
    });
  });

  it('are the ones of the person where both files have one, and nothing when a file cannot be read', () => {
    const shared = { language: 'French', attribution: { commit: 'a', url: 'x' }, outputStyle: 7 };
    expect(passedOn([shared, { language: 'German' }])).toEqual({
      ...{ language: 'German', attribution: { commit: 'a' } },
    });
    expect(passedOn([undefined, 'text'])).toEqual({});
  });
});
