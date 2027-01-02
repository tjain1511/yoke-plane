import type {
  Activity,
  AgentAnswers,
  AgentQuestion,
  AccessEndReason,
  AccessKind,
  AccountLimits,
  ApiTokenView,
  Approval,
  AwsSignInStatus,
  AuditEntry,
  ComputeKind,
  ConnectorAuth,
  ConnectorCredentialMode,
  ConnectorToolChanges,
  ConnectorTransport,
  CommitAuthor,
  CoolingReason,
  CostSource,
  ErrorCode,
  EventDeliveryView,
  EventSubscriptionView,
  GitAccountAuth,
  GitCloneProblem,
  GitHostKind,
  HarnessAccountMode,
  HarnessKind,
  ImageMediaType,
  LimitHit,
  ListeningPort,
  MachineBrowser,
  MachineServer,
  MachineSize,
  LiveLimitsOutcome,
  MachineNetworkState,
  MachineStatus,
  Message,
  MessageAbout,
  PublicEventType,
  PermissionMode,
  PullRequest,
  ReasoningEffort,
  RepositoryTask,
  RepositoryChanges,
  RepositoryOutcome,
  ResolvedSetting,
  Role,
  PluginContents,
  PluginOrigin,
  SkillOrigin,
  SecretBindingMode,
  SecretDelivery,
  SecretSourceConfig,
  ResourceKind,
  SecretSourceKind,
  SessionRepository,
  SessionRepositoryInput,
  SettingEntry,
  SettingScope,
  SignatureScheme,
  TokenScope,
  WebhookDeliveryStatus,
  WebhookMode,
  InvitationStatus,
  ToolEffect,
  TurnStatus,
  UnavailableCode,
  StoredSessionEvent,
  FileKind,
  WorkspaceOverview,
  WorkspaceTask,
} from '@yoke/contracts';
import type { StoredSessionStatus } from '@yoke/domain';
import type { ColumnType, Generated, JSONColumnType } from 'kysely';

export type JsonObject = Record<string, unknown>;
/** Read as a value, written as text made by `toJson`. */
type Json<T extends object | null = JsonObject> = JSONColumnType<T, JsonText<T>, JsonText<T>>;
type JsonText<T> = null extends T ? string | null : string;

/** One tool as its server described it. */
export interface StoredTool {
  /** The server's own name. */
  name: string;
  /** Changes when anything in `definition` does. */
  hash: string;
  /** The MCP `Tool` object. */
  definition: JsonObject;
}

export type TurnTrigger = 'user' | 'api' | 'webhook';
/** Any JSON value, SQL's null included. */
type AnyJson = ColumnType<unknown, string | null, string | null>;

/**
 * Typed view of the tables created by packages/db/migrations. Update both together;
 * schema.integration.test.ts fails when they differ.
 */
export interface Database {
  schema_migrations: { version: string; checksum: string; applied_at: Generated<Date> };
  /** No longer written. Drop it in a later release. */
  seed_runs: { name: string; applied_at: Generated<Date> };

  users: {
    id: string;
    email: string;
    display_name: string;
    disabled_at: Date | null;
    created_at: Generated<Date>;
    service_organization_id: string | null;
  };
  identities: {
    id: string;
    user_id: string;
    issuer: string;
    subject: string;
    created_at: Generated<Date>;
  };
  organizations: {
    id: string;
    slug: string;
    name: string;
    sso_required: Generated<boolean>;
    created_at: Generated<Date>;
  };
  memberships: {
    id: string;
    organization_id: string;
    user_id: string;
    role: Role;
    created_at: Generated<Date>;
  };
  web_sessions: {
    id: string;
    user_id: string;
    token_hash: string;
    active_organization_id: string | null;
    created_at: Generated<Date>;
    expires_at: Date;
    revoked_at: Date | null;
  };
  user_ssh_keys: {
    id: string;
    user_id: string;
    name: string;
    type: string;
    public_key: string;
    fingerprint: string;
    created_at: Date;
    last_used_at: Date | null;
    removed_at: Date | null;
  };
  projects: {
    id: string;
    organization_id: string;
    slug: string;
    name: string;
    created_at: Generated<Date>;
  };

  secrets: {
    id: string;
    organization_id: string;
    owner_user_id: string | null;
    kind: string;
    ciphertext: Buffer;
    key_id: string;
    nonce: Buffer;
    version: Generated<number>;
    created_at: Generated<Date>;
    rotated_at: Date | null;
    name: string;
    wrapped_key: Buffer;
    fingerprint: string;
    last_used_at: Date | null;
    revoked_at: Date | null;
  };
  provider_profiles: {
    id: string;
    organization_id: string;
    project_id: string | null;
    kind: ComputeKind;
    name: string;
    note: string | null;
    current_version: Generated<number>;
    created_at: Generated<Date>;
    disabled_at: Date | null;
    /** Set once somebody deleted it. It stays until its provider was cleaned up. */
    removing_at: Date | null;
    /** Only history shows it from then on. */
    removed_at: Date | null;
    removal_error: string | null;
  };
  provider_profile_versions: {
    id: string;
    organization_id: string;
    profile_id: string;
    version: number;
    schema_version: Generated<number>;
    config: Json;
    capabilities: Json;
    credential_secret_id: string | null;
    created_at: Generated<Date>;
    validated_at: Date | null;
    checked_at: Date | null;
    problems: Json<string[]>;
  };

  harness_accounts: {
    id: string;
    organization_id: string;
    owner_user_id: string | null;
    harness: HarnessKind;
    mode: HarnessAccountMode;
    label: string;
    secret_id: string;
    created_by: string;
    created_at: Generated<Date>;
    revoked_at: Date | null;
    last_assigned_at: Date | null;
    consecutive_failures: Generated<number>;
    cooling_until: Date | null;
    cooling_reason: CoolingReason | null;
  };
  harness_account_pools: {
    id: string;
    organization_id: string;
    name: string;
    harness: HarnessKind;
    max_sessions_per_account: number;
    created_by: string;
    created_at: Date;
    removed_at: Date | null;
  };
  harness_account_pool_members: {
    organization_id: string;
    pool_id: string;
    account_id: string;
    harness: HarnessKind;
  };
  sessions: {
    id: string;
    organization_id: string;
    project_id: string;
    owner_user_id: string;
    provider_profile_id: string;
    provider_profile_version_id: string | null;
    harness_account_id: string | null;
    harness: HarnessKind;
    title: string;
    status: StoredSessionStatus;
    config_version: Generated<number>;
    idle_timeout_seconds: number;
    max_lifetime_seconds: number;
    settings_sources: Json<Record<string, string>>;
    settings: ColumnType<Partial<Record<string, ResolvedSetting>>, string | undefined, never>;
    last_activity_at: Date;
    next_message_seq: Generated<number>;
    next_event_seq: Generated<number>;
    created_at: Generated<Date>;
    harness_account_pool_id: string | null;
    model: string | null;
    reasoning_effort: ReasoningEffort | null;
    permission_mode: PermissionMode | null;
    cleared_through_seq: number | null;
    deletion_requested_at: Date | null;
    deleted_at: Date | null;
    github_token: Generated<boolean>;
  };
  session_pins: {
    organization_id: string;
    user_id: string;
    session_id: string;
    pinned_at: Date;
  };
  session_views: {
    organization_id: string;
    user_id: string;
    session_id: string;
    seen_at: Date;
  };
  session_vms: {
    id: string;
    organization_id: string;
    session_id: string;
    generation: number;
    profile_version_id: string;
    machine_key: string;
    provider_ref: Json<JsonObject | null>;
    status: MachineStatus;
    status_changed_at: Date;
    working: Generated<boolean>;
    last_heartbeat_at: Date | null;
    lifetime_deadline_at: Date;
    idle_deadline_at: Date;
    harness_session_ref: string | null;
    failure: string | null;
    created_at: Date;
    destroyed_at: Date | null;
    runtime_access: AccessKind[] | null;
    runtime_workspace: number | null;
    superseded_at: Date | null;
    listening_ports: ColumnType<ListeningPort[], string | undefined, string>;
    announced_ports: Generated<number[]>;
    work_directory: string | null;
    browser: Json<MachineBrowser | null>;
    mcp_servers: Json<MachineServer[] | null>;
    size: Json<MachineSize | null>;
    environment_at: Date | null;
    runtime_environment: boolean | null;
  };
  access_grants: {
    id: string;
    organization_id: string;
    session_id: string;
    session_vm_id: string;
    generation: number;
    user_id: string;
    web_session_id: string | null;
    kind: AccessKind;
    target_port: number | null;
    created_at: Date;
    expires_at: Date;
    ticket_hash: string;
    ticket_expires_at: Date;
    ticket_used_at: Date | null;
    dial_url: string | null;
    machine_token_hash: string | null;
    machine_token_hash_before: string | null;
    requested_at: Date | null;
    machine_token_used_at: Date | null;
    connected_at: Date | null;
    ended_at: Date | null;
    end_reason: AccessEndReason | null;
    bytes_to_machine: Generated<number>;
    bytes_from_machine: Generated<number>;
    view_only: Generated<boolean>;
    clipboard: Generated<boolean>;
    label: string | null;
    page_grant_id: string | null;
    page_name: string | null;
    is_public: Generated<boolean>;
    ssh_key_id: string | null;
    follows_server: Generated<boolean>;
    server_gone_at: Date | null;
  };
  access_ssh_connections: {
    id: string;
    organization_id: string;
    grant_id: string;
    opened_at: Date;
    seen_at: Date;
  };
  access_page_visits: {
    id: string;
    organization_id: string;
    grant_id: string;
    ticket_hash: string;
    ticket_expires_at: Date;
    cookie_hash: string | null;
    created_at: Date;
    user_id: string | null;
    web_session_id: string | null;
  };
  turns: {
    id: string;
    organization_id: string;
    session_id: string;
    generation: number | null;
    status: TurnStatus;
    trigger: TurnTrigger;
    error: string | null;
    usage: Json<Record<string, number> | null>;
    created_at: Generated<Date>;
    started_at: Date | null;
    ended_at: Date | null;
    interrupt_requested_at: Date | null;
    interrupt_delivered_at: Date | null;
    waiting_since: Date | null;
    finish_delivered_at: Date | null;
    joined_turn_id: string | null;
    send_now_at: Date | null;
    join_delivered_at: Date | null;
    pause_requested_at: Date | null;
    pause_delivered_at: Date | null;
    stopped_at: Date | null;
    request_id: string | null;
    model: string | null;
    reasoning_effort: ReasoningEffort | null;
    permission_mode: PermissionMode | null;
    reported_model: string | null;
    harness_account_id: string | null;
    account_mode: HarnessAccountMode | null;
  };
  messages: {
    id: string;
    organization_id: string;
    session_id: string;
    seq: number;
    role: Message['role'];
    body: string;
    turn_id: string | null;
    about: Json<MessageAbout | null>;
    created_at: Generated<Date>;
  };
  activity_messages: {
    id: string;
    organization_id: string;
    session_id: string;
    turn_id: string;
    activity_id: string;
    body: string;
    sent_by: string;
    created_at: Date;
    delivered_at: Date | null;
  };
  attachments: {
    id: string;
    organization_id: string;
    uploaded_by: string;
    session_id: string | null;
    message_id: string | null;
    position: number | null;
    name: string;
    media_type: ImageMediaType;
    bytes: number;
    width: number;
    height: number;
    created_at: Date;
  };
  attachment_contents: {
    attachment_id: string;
    organization_id: string;
    content: Buffer;
  };
  events: {
    id: string;
    organization_id: string;
    session_id: string;
    seq: number;
    turn_id: string | null;
    turn_seq: number | null;
    type: string;
    payload: Json<StoredSessionEvent>;
    created_at: Generated<Date>;
  };
  approvals: {
    id: string;
    organization_id: string;
    session_id: string;
    turn_id: string;
    call_id: string;
    harness_approval_id: string | null;
    activity_id: string | null;
    source: Approval['source'];
    connector: string;
    tool: string;
    /** Any JSON value, not only an object. */
    arguments: Json;
    questions: Json<AgentQuestion[] | null>;
    answers: Json<AgentAnswers | null>;
    status: Approval['status'];
    answered_by: string | null;
    answered_at: Date | null;
    expires_at: Date;
    created_at: Generated<Date>;
    delivered_at: Date | null;
    remember_connector_id: string | null;
  };
  session_activities: {
    organization_id: string;
    session_id: string;
    turn_id: string;
    id: string;
    status: Activity['status'];
    activity: Json<Activity>;
    updated_at: Date;
    stop_requested_at: Date | null;
    stop_delivered_at: Date | null;
  };
  runtime_tokens: {
    id: string;
    organization_id: string;
    session_vm_id: string;
    token_hash: string;
    created_at: Generated<Date>;
    expires_at: Date;
    used_at: Date | null;
    replaces_id: string | null;
    revoked_at: Date | null;
  };

  connectors: {
    id: string;
    organization_id: string;
    owner_user_id: string | null;
    name: string;
    display_name: string;
    transport: ConnectorTransport;
    url: string | null;
    command: string | null;
    args: Json<string[]>;
    environment: Json<Record<string, string>>;
    auth: ConnectorAuth;
    header_name: string | null;
    credential_variable: string | null;
    credential_mode: ConnectorCredentialMode;
    harnesses: Json<HarnessKind[] | null>;
    default_effect: ToolEffect;
    allow_read_only: boolean;
    policy_locked: boolean;
    tools: Json<StoredTool[] | null>;
    tools_hash: string | null;
    tools_refreshed_at: Date | null;
    tools_changed_at: Date | null;
    tools_changes: Json<ConnectorToolChanges | null>;
    refresh_problem: string | null;
    created_by: string;
    created_at: Generated<Date>;
    disabled_at: Date | null;
    removed_at: Date | null;
    plugin_id: string | null;
    plugin_name: string | null;
    plugin_server: string | null;
  };
  connector_credentials: {
    id: string;
    organization_id: string;
    connector_id: string;
    user_id: string | null;
    secret_id: string;
    created_by: string;
    created_at: Generated<Date>;
    revoked_at: Date | null;
    sign_in_required_at: Date | null;
  };
  connector_harness_sign_ins: {
    organization_id: string;
    connector_id: string;
    user_id: string;
    harness: HarnessKind;
    secret_id: string;
    version: number;
    signed_in_at: Date;
    expires_at: Date | null;
    renewed_at: Date | null;
    renewing_until: Date | null;
    ended_at: Date | null;
  };
  connector_harness_sign_in_starts: {
    id: string;
    organization_id: string;
    connector_id: string;
    user_id: string;
    harness: HarnessKind;
    expires_at: Date;
  };
  connector_oauth: {
    organization_id: string;
    connector_id: string;
    scopes: Json<string[]>;
    server: Json<JsonObject | null>;
    resource: string | null;
    client_source: 'entered' | 'registered' | null;
    client_id: string | null;
    client_secret_id: string | null;
    client_auth_method: string | null;
    client_secret_expires_at: Date | null;
    client_callback_port: number | null;
    updated_by: string;
    updated_at: Date;
  };
  connector_oauth_states: {
    state_hash: string;
    organization_id: string;
    connector_id: string;
    user_id: string;
    shared: boolean;
    issuer: string;
    client_id: string;
    expires_at: Date;
  };
  git_apps: {
    organization_id: string;
    host: GitHostKind;
    slug: string;
    client_id: string;
    client_secret_id: string;
    updated_by: string;
    updated_at: Date;
  };
  git_accounts: {
    id: string;
    organization_id: string;
    user_id: string;
    host: GitHostKind;
    host_user_id: string;
    login: string;
    display_name: string | null;
    auth: GitAccountAuth;
    secret_id: string;
    expires_at: Date | null;
    reconnect_required_at: Date | null;
    created_at: Date;
    connected_at: Date;
    revoked_at: Date | null;
  };
  harness_sign_ins: {
    id: string;
    organization_id: string;
    user_id: string;
    harness: HarnessKind;
    account_id: string | null;
    label: string | null;
    expires_at: Date;
  };
  git_oauth_states: {
    state_hash: string;
    organization_id: string;
    user_id: string;
    host: GitHostKind;
    client_id: string;
    expires_at: Date;
  };
  session_repositories: {
    id: string;
    session_id: string;
    organization_id: string;
    host: GitHostKind;
    full_name: string;
    url: string;
    account_id: string | null;
    requested_ref: string | null;
    branch: string | null;
    commit_sha: string | null;
    status: Generated<SessionRepository['status']>;
    problem: GitCloneProblem | null;
    generation: number | null;
    updated_at: Date;
    base_branch: string | null;
    work_branch: string | null;
    changes: Json<RepositoryChanges | null>;
    changes_at: Date | null;
    pull_request: Json<PullRequest | null>;
    pull_request_asked_at: Date | null;
    position: Generated<number>;
    directory: string | null;
    removed_at: Date | null;
  };
  repository_operations: {
    id: string;
    organization_id: string;
    session_id: string;
    repository_id: string | null;
    session_vm_id: string;
    requested_by: string;
    via: Json<{ kind: 'api_token' | 'webhook'; id: string } | null>;
    action: Json<RepositoryTask>;
    author: Json<CommitAuthor | null>;
    created_at: Date;
    expires_at: Date;
    sent_at: Date | null;
    outcome: Json<RepositoryOutcome | null>;
    ended_at: Date | null;
  };
  workspace_requests: {
    id: string;
    organization_id: string;
    session_id: string;
    session_vm_id: string;
    task: Json<WorkspaceTask>;
    created_at: Date;
    expires_at: Date;
    sent_at: Date | null;
    outcome: string | null;
  };
  workspace_overviews: {
    session_id: string;
    organization_id: string;
    overview: Json<WorkspaceOverview>;
    reported_at: Date;
  };
  artifacts: {
    id: string;
    organization_id: string;
    session_id: string;
    path: string;
    title: string;
    file_kind: FileKind;
    media_type: string;
    bytes: number;
    sha256: string;
    created_at: Date;
    updated_at: Date;
    deleted_at: Date | null;
  };
  artifact_contents: {
    artifact_id: string;
    organization_id: string;
    content: Buffer;
  };
  secret_sources: {
    id: string;
    organization_id: string;
    project_id: string | null;
    owner_user_id: string | null;
    name: string;
    kind: SecretSourceKind;
    config: Json<SecretSourceConfig>;
    credential_secret_id: string | null;
    version: Generated<number>;
    checked_at: Date | null;
    problem: string | null;
    created_by: string;
    created_at: Date;
    disabled_at: Date | null;
    removed_at: Date | null;
    last_used_at: Date | null;
    required: Generated<boolean>;
    failing_since: Date | null;
    failing_code: UnavailableCode | null;
    failing_problem: string | null;
  };
  aws_sign_ins: {
    id: string;
    organization_id: string;
    source_id: string;
    user_id: string;
    status: AwsSignInStatus;
    secret_id: string;
    user_code: string | null;
    verification_uri: string | null;
    expires_at: Date;
    poll_seconds: number;
    next_ask_at: Date;
    problem: string | null;
    created_at: Date;
    signed_in_at: Date | null;
    ends_at: Date | null;
  };
  secret_leases: {
    id: string;
    organization_id: string;
    source_id: string;
    session_id: string;
    turn_id: string | null;
    machine_id: string | null;
    secret_id: string;
    created_at: Date;
    expires_at: Date | null;
    attempts: Generated<number>;
    next_attempt_at: Date;
    ended_at: Date | null;
    outcome: 'revoked' | 'expired' | 'failed' | null;
    released_at: Date | null;
  };
  network_peers: {
    id: string;
    organization_id: string;
    source_id: string;
    address: string;
    public_key: string;
    private_secret_id: string;
    machine_id: string | null;
    created_at: Date;
    removed_at: Date | null;
  };
  machine_networks: {
    organization_id: string;
    machine_id: string;
    source_id: string;
    state: MachineNetworkState;
    problem: string | null;
    address: string | null;
    routes: Json<string[]>;
    changed_at: Date;
  };
  identity_keys: {
    id: string;
    public_jwk: Json<Record<string, string>>;
    ciphertext: Buffer;
    nonce: Buffer;
    wrapped_key: Buffer;
    key_id: string;
    created_at: Date;
  };
  secret_bindings: {
    id: string;
    organization_id: string;
    source_id: string;
    project_id: string | null;
    mode: SecretBindingMode;
    delivery: Json<SecretDelivery>;
    created_by: string;
    created_at: Date;
    removed_at: Date | null;
  };
  session_secret_bindings: {
    organization_id: string;
    session_id: string;
    binding_id: string;
    chosen_by: string;
    chosen_at: Date;
    left_out: Generated<boolean>;
  };
  session_unavailable: {
    organization_id: string;
    session_id: string;
    kind: ResourceKind;
    resource_id: string;
    name: string;
    code: UnavailableCode;
    reason: string;
    since: Date;
  };
  connector_tool_rules: {
    id: string;
    organization_id: string;
    connector_id: string;
    user_id: string | null;
    tool: string;
    effect: ToolEffect;
    locked: boolean;
    updated_by: string;
    updated_at: Date;
  };
  session_tool_grants: {
    organization_id: string;
    session_id: string;
    connector_id: string;
    tool: string;
    granted_by: string;
    granted_at: Date;
  };
  session_repository_servers: {
    organization_id: string;
    session_id: string;
    digest: string;
    name: string;
    enabled_by: string;
    enabled_at: Date;
  };
  session_connectors: {
    organization_id: string;
    session_id: string;
    connector_id: string;
    connector_name: string;
    granted_by: string;
    granted_at: Date;
  };
  skills: {
    id: string;
    organization_id: string;
    owner_user_id: string | null;
    project_id: string | null;
    name: string;
    on_by_default: boolean;
    current_version: number;
    created_by: string;
    created_at: Date;
    updated_at: Date;
    disabled_at: ColumnType<Date | null, Date | null | undefined>;
    removed_at: ColumnType<Date | null, Date | null | undefined>;
  };
  skill_versions: {
    id: string;
    organization_id: string;
    skill_id: string;
    version: number;
    description: string;
    when_to_use: string;
    origin: Json<SkillOrigin>;
    file_count: number;
    bytes: number;
    package_bytes: number;
    digest: string;
    created_by: string;
    created_at: Date;
  };
  skill_contents: {
    version_id: string;
    organization_id: string;
    content: Buffer;
  };
  session_skills: {
    organization_id: string;
    session_id: string;
    skill_id: string;
    skill_name: string;
    granted_by: string;
    granted_at: Date;
  };
  turn_skills: {
    organization_id: string;
    session_id: string;
    turn_id: string;
    version_id: string;
  };
  plugins: {
    id: string;
    organization_id: string;
    owner_user_id: string | null;
    project_id: string | null;
    name: string;
    on_by_default: boolean;
    current_version: number;
    created_by: string;
    created_at: Date;
    updated_at: Date;
    disabled_at: ColumnType<Date | null, Date | null | undefined>;
    removed_at: ColumnType<Date | null, Date | null | undefined>;
  };
  plugin_versions: {
    id: string;
    organization_id: string;
    plugin_id: string;
    version: number;
    contents: Json<PluginContents>;
    origin: Json<PluginOrigin>;
    file_count: number;
    bytes: number;
    package_bytes: number;
    digest: string;
    created_by: string;
    created_at: Date;
  };
  plugin_contents: {
    version_id: string;
    organization_id: string;
    content: Buffer;
  };
  session_plugins: {
    organization_id: string;
    session_id: string;
    plugin_id: string;
    plugin_name: string;
    granted_by: string;
    granted_at: Date;
    without_connectors: Generated<boolean>;
  };
  turn_plugins: {
    organization_id: string;
    session_id: string;
    turn_id: string;
    version_id: string;
  };
  gateway_tokens: {
    id: string;
    organization_id: string;
    session_id: string;
    session_vm_id: string;
    turn_id: string;
    token_hash: string;
    created_at: Generated<Date>;
    expires_at: Date;
  };
  connector_refreshes: {
    id: string;
    organization_id: string;
    connector_id: string;
    user_id: string;
    token_hash: string;
    expires_at: Date;
  };

  audit_log: {
    id: string;
    organization_id: string;
    at: Date;
    actor_user_id: string | null;
    actor_kind: AuditEntry['actorKind'];
    action: string;
    target_type: string;
    target_id: string | null;
    outcome: AuditEntry['outcome'];
    detail: Json;
  };
  jobs: {
    id: string;
    organization_id: string | null;
    kind: string;
    key: string;
    payload: Json;
    run_at: Date;
    attempts: Generated<number>;
    leased_until: Date | null;
    leased_by: string | null;
    created_at: Generated<Date>;
    finished_at: Date | null;
    last_error: string | null;
  };
  idempotency_keys: {
    id: string;
    organization_id: string;
    actor: string;
    key: string;
    request_hash: string;
    response: Json<JsonObject | null>;
    created_at: Generated<Date>;
    expires_at: Date;
  };
  settings_values: {
    id: string;
    organization_id: string | null;
    scope: SettingScope;
    scope_id: string | null;
    key: string;
    value: AnyJson;
    has_value: Generated<boolean>;
    schema_version: Generated<number>;
    locked: Generated<boolean>;
    cap: AnyJson;
    updated_at: Generated<Date>;
  };
  settings_changes: {
    id: string;
    seq: Generated<number>;
    change_set_id: string;
    organization_id: string | null;
    actor_user_id: string | null;
    via: string;
    scope: SettingScope;
    scope_id: string | null;
    key: string;
    before: Json<SettingEntry | null>;
    after: Json<SettingEntry | null>;
    rollback_to: string | null;
    created_at: Generated<Date>;
  };
  usage_records: {
    id: string;
    organization_id: string;
    session_vm_id: string;
    session_id: string;
    project_id: string;
    user_id: string;
    harness: HarnessKind;
    provider_kind: ComputeKind;
    provider_profile_id: string;
    started_at: Date;
    ended_at: Date | null;
  };
  usage_segments: {
    id: string;
    organization_id: string;
    record_id: string;
    state: 'running' | 'paused';
    started_at: Date;
    ended_at: Date | null;
  };
  turn_model_usage: {
    id: string;
    organization_id: string;
    turn_id: string;
    session_id: string;
    project_id: string;
    user_id: string;
    harness: HarnessKind;
    provider_profile_id: string;
    harness_account_id: string | null;
    account_mode: HarnessAccountMode | null;
    model: string | null;
    input_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
    output_tokens: number;
    reasoning_tokens: number;
    /** Money only with an API key. */
    cost_micros: number | null;
    cost_source: CostSource;
    ended_at: Date;
    /** Its turn ended without a final report. */
    partial: Generated<boolean>;
  };
  harness_account_limits: {
    account_id: string;
    organization_id: string;
    plan: string | null;
    windows: Json<AccountLimits['windows']>;
    observed_at: Date | null;
    /** Null as well when the vendor was asked. */
    observed_turn_id: string | null;
    asked_at: Generated<Date | null>;
    ask_failure: Generated<Extract<LiveLimitsOutcome, 'login_refused' | 'unavailable'> | null>;
    hit_at: Date | null;
    hit_turn_id: string | null;
    hit: Json<LimitHit | null>;
  };
  invitations: {
    id: string;
    organization_id: string;
    email: string;
    role: Role;
    /** A `pending` one past `expires_at` has expired too. */
    status: InvitationStatus;
    invited_by: string;
    created_at: Date;
    expires_at: Date;
    resolved_at: Date | null;
    resolved_by: string | null;
  };

  api_tokens: {
    id: string;
    organization_id: string;
    kind: ApiTokenView['kind'];
    user_id: string;
    name: string;
    prefix: string;
    token_hash: string;
    scopes: Json<TokenScope[]>;
    project_id: string | null;
    created_by: string;
    created_at: Date;
    expires_at: Date;
    last_used_at: Date | null;
    revoked_at: Date | null;
  };
  rate_limits: {
    organization_id: string;
    bucket: string;
    tokens: number;
    allowed: boolean;
    updated_at: Date;
  };
  webhook_endpoints: {
    id: string;
    organization_id: string;
    name: string;
    project_id: string;
    owner_user_id: string;
    harness: HarnessKind;
    harness_account_id: string | null;
    harness_account_pool_id: string | null;
    provider_profile_id: string | null;
    connector_ids: Json<string[]>;
    prompt_template: string;
    mode: WebhookMode;
    conversation_key_path: string | null;
    signature_scheme: SignatureScheme;
    delivery_id_header: string;
    store_payload_excerpt: boolean;
    rate_limit_per_minute: number;
    enabled: boolean;
    secret_id: string;
    previous_secret_id: string | null;
    previous_secret_until: Date | null;
    repository: Json<SessionRepositoryInput | null>;
    created_at: Date;
    removed_at: Date | null;
  };
  webhook_deliveries: {
    id: string;
    organization_id: string;
    endpoint_id: string;
    external_id: string;
    payload_sha256: string;
    payload_excerpt: string | null;
    status: WebhookDeliveryStatus;
    session_id: string | null;
    turn_id: string | null;
    error_code: ErrorCode | null;
    error_message: string | null;
    retryable: Generated<boolean>;
    attempts: Generated<number>;
    duplicates: Generated<number>;
    received_at: Date;
    finished_at: Date | null;
  };
  webhook_signatures: {
    organization_id: string;
    endpoint_id: string;
    signed_sha256: string;
    delivery_id: string;
  };
  webhook_conversations: {
    organization_id: string;
    endpoint_id: string;
    conversation_key: string;
    session_id: string | null;
  };
  event_subscriptions: {
    id: string;
    organization_id: string;
    name: string;
    url: string;
    event_types: Json<PublicEventType[]>;
    project_id: string | null;
    include_content: boolean;
    secret_id: string;
    disabled_reason: EventSubscriptionView['disabledReason'];
    consecutive_failures: Generated<number>;
    created_by: string;
    created_at: Date;
    removed_at: Date | null;
  };
  event_deliveries: {
    id: string;
    organization_id: string;
    subscription_id: string;
    event_id: string;
    event_type: PublicEventType;
    session_id: string;
    body: string;
    status: EventDeliveryView['status'];
    attempts: Generated<number>;
    next_attempt_at: Date | null;
    response_status: number | null;
    error: string | null;
    redelivery_of: string | null;
    created_at: Date;
    finished_at: Date | null;
  };
}
