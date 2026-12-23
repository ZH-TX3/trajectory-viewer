// ── Trajectory Type Definitions ──────────────────────────────────────────

export interface TrajectoryData {
  sessionId: string;
  providerId: string;
  events: TrajectoryEvent[];
  metadata: TrajectoryMetadata;
  /** Subagents this session dispatched (Claude only; empty elsewhere). */
  subagents: SubagentRun[];
}

// ── Subagents ────────────────────────────────────────────────────────────

export interface SubagentUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}

export interface SubagentStats {
  readCount: number;
  searchCount: number;
  bashCount: number;
  editFileCount: number;
  linesAdded: number;
  linesRemoved: number;
  otherToolCount: number;
}

/** One dispatched subagent, as recorded beside the main session. */
export interface SubagentRun {
  agentId: string;
  toolCallId: string | null;
  agentType: string | null;
  description: string | null;
  name: string | null;
  spawnDepth: number;
  parentAgentId: string | null;
  isFork: boolean;
  stoppedByUser: boolean;
  model: string | null;
  worktreePath: string | null;
  worktreeBranch: string | null;
  /** completed | failed | stopped | killed | async_launched | forked */
  status: string | null;
  durationMs: number | null;
  totalTokens: number | null;
  toolUseCount: number | null;
  usage: SubagentUsage | null;
  stats: SubagentStats | null;
  result: string | null;
  /** Whether a transcript exists to drill into. */
  hasTranscript: boolean;
}

export interface TrajectoryMetadata {
  model: string | null;
  totalInputTokens: number | null;
  totalOutputTokens: number | null;
  totalDurationMs: number | null;
  eventCount: number;
}

export type TrajectoryEventType =
  | 'user-message'
  | 'assistant-message'
  | 'tool-call'
  | 'tool-result'
  | 'turn-boundary'
  | 'compaction'
  | 'api-error';

export interface TrajectoryEvent {
  seq: number;
  ts: number;
  eventType: TrajectoryEventType;
  role: string | null;
  content: string | null;
  contentBlocks: ContentBlock[] | null;
  toolCallId: string | null;
  toolName: string | null;
  toolArgs: string | null;
  toolResult: string | null;
  isError: boolean | null;
  turn: number | null;
  step: number | null;
  durationMs: number | null;
  ttftMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  model: string | null;
  provider: string | null;
  /** The record's id and the id it hangs off, as the provider wrote them. */
  uuid: string | null;
  parentUuid: string | null;
}

export interface ContentBlock {
  blockType: string;
  text: string | null;
  toolCallId: string | null;
  toolName: string | null;
  toolArgs: string | null;
  imageSrc: string | null;
}

// ── Session Types ────────────────────────────────────────────────────────

export interface SessionMeta {
  providerId: string;
  sessionId: string;
  title?: string | null;
  summary?: string | null;
  projectDir?: string | null;
  projectGroup?: string | null;
  /** The session that spawned this one (OpenCode subagent sessions). */
  parentSessionId?: string | null;
  createdAt?: number | null;
  lastActiveAt?: number | null;
  sourcePath?: string | null;
  resumeCommand?: string | null;
}

/**
 * One Markdown memory document for a project.
 *
 * Claude keeps these in `memory/` beside the session files, so every
 * session of a project sees the same set.
 */
export interface MemoryDoc {
  /** File name, e.g. `feedback_quantified_eval.md`. */
  fileName: string;
  /** Frontmatter `name`, when present. */
  name?: string | null;
  /** One-line summary shown in the list. */
  description?: string | null;
  /** `feedback` | `project` | `reference`. */
  kind?: string | null;
  /** The session that wrote this memory. */
  originSessionId?: string | null;
  updatedAt?: number | null;
  /** `MEMORY.md` is the project index, not a single fact. */
  isIndex: boolean;
  /** Markdown body, frontmatter stripped. */
  content: string;
}

export interface SessionMessage {
  role: string;
  content: string;
  ts?: number | null;
  /** Subagents this message dispatched (Claude only; absent elsewhere). One
   *  assistant message can hold several `Agent` calls. */
  subagents?: SubagentRun[];
  /** The transcript record this message came from (Claude only). A restored
   *  conversation starts at a node, so the node's own id names the fork point. */
  uuid?: string | null;
}

// ── Backup & Restore Types ───────────────────────────────────────────────

export interface ProviderSessionInfo {
  providerId: string;
  path?: string | null;
  exists: boolean;
  fileCount: number;
  totalBytes: number;
}

export interface BackupProviderStat {
  providerId: string;
  fileCount: number;
  totalBytes: number;
}

export interface BackupResult {
  filePath: string;
  sizeBytes: number;
  providers: BackupProviderStat[];
}

export interface RestoreResult {
  providers: BackupProviderStat[];
  safetyBackupDir?: string | null;
  warnings: string[];
}

export interface BackupEntry {
  filename: string;
  sizeBytes: number;
  createdAt: number;
}

export interface BackupSettings {
  intervalHours: number;
  retainCount: number;
}

export interface TrashEntry {
  id: string;
  providerId: string;
  sessionId: string;
  title: string;
  deletedAt: number;
  sizeBytes: number;
}

export interface TrashManifest {
  providerId: string;
  sessionId: string;
  title: string;
  deletedAt: number;
  kind: string;
  items: Array<{ originalPath: string; storedName: string }>;
}

// ── Config Hub Types ─────────────────────────────────────────────────────

export type ResourceKind = 'skill' | 'agent' | 'prompt' | 'mcp' | 'config';

/** How one tool relates to a resource. */
export type AppState = 'linked' | 'copied' | 'drifted' | 'absent';

export interface ConfigResource {
  id: string;
  kind: ResourceKind;
  name: string;
  description?: string | null;
  ssotPath?: string | null;
  inSsot: boolean;
  /** Per-tool state, keyed by tool id. */
  apps: Record<string, AppState>;
}

export interface ToolInfo {
  id: string;
  displayName: string;
  installed: boolean;
  /** Resource kinds this tool can link (e.g. `["skill", "agent"]`). */
  linkableKinds: ResourceKind[];
  hasPrompt: boolean;
  hasMcp: boolean;
}

export type ConfigFormat = 'json' | 'toml' | 'yaml' | 'markdown';

export interface ConfigFileContent {
  label: string;
  path: string;
  format: ConfigFormat;
  exists: boolean;
  content?: string | null;
}

export interface ToolConfigs {
  toolId: string;
  displayName: string;
  installed: boolean;
  prompt?: ConfigFileContent | null;
  files: ConfigFileContent[];
}

/** A tool's config root as the settings UI sees it. */
export interface ToolRootInfo {
  toolId: string;
  displayName: string;
  defaultRoot?: string | null;
  overrideRoot?: string | null;
}

export interface HubSnapshot {
  tools: ToolInfo[];
  resources: ConfigResource[];
  configs: ToolConfigs[];
}

export interface ImportPreview {
  kind: ResourceKind;
  name: string;
  toolId: string;
  sourcePath: string;
  targetPath: string;
  conflict: boolean;
  action: string;
}

// ── Config Hub: MCP Types ────────────────────────────────────────────────

export type McpServerType = 'stdio' | 'http' | 'sse';

/** Canonical MCP server spec (the unified store format). */
export interface McpServerSpec {
  type?: McpServerType;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  [key: string]: unknown;
}

export interface McpServer {
  id: string;
  name: string;
  description?: string | null;
  server: McpServerSpec;
  /** Per-tool enablement (`claude` / `codex` / `opencode`). */
  apps: Record<string, boolean>;
}

export interface McpEditorState {
  id: string;
  name: string;
  description: string;
  type: McpServerType;
  command: string;
  args: string;
  env: string;
  url: string;
  headers: string;
  apps: Record<string, boolean>;
}

/** Result of a live MCP handshake test. */
export interface McpTestResult {
  ok: boolean;
  latencyMs: number;
  serverName?: string | null;
  serverVersion?: string | null;
  message: string;
}

// ── Config Hub: Profile Types ────────────────────────────────────────────

/** A named snapshot of which resources are enabled for which tools. */
export interface Profile {
  name: string;
  /** Skills/agents: resource id → tool ids it's enabled for. */
  resources: Record<string, string[]>;
  /** MCP servers: server id → tool ids it's enabled for. */
  mcpServers: Record<string, string[]>;
  createdAt: number;
}

/** Outcome of applying a profile. */
export interface ApplyReport {
  enabled: number;
  disabled: number;
  /** Resources skipped because the tool holds an unmanaged copy. */
  skipped: string[];
  errors: string[];
}

/** A profile plus the current live state, for the editor. */
export interface ProfileDetail {
  name: string;
  resources: Record<string, string[]>;
  mcpServers: Record<string, string[]>;
  /** resource id → tool id → enabled (current live state). */
  liveResources: Record<string, Record<string, boolean>>;
  /** server id → tool id → enabled (current live state). */
  liveMcp: Record<string, Record<string, boolean>>;
}
// ── Cross-session search ─────────────────────────────────────────────────

/** One matching message from the cross-session index. */
export interface SearchHit {
  sessionKey: string;
  provider: string;
  sessionId: string;
  title: string;
  role: string;
  ts?: number | null;
  /** Original text around the match. */
  snippet: string;
  /** Character offset of the match inside `snippet` (null when the hit came
   *  from the session title rather than the body). */
  matchStart?: number | null;
  matchLen: number;
}

/** Hits for one session, i.e. one conversation in the result list. */
export interface SearchSessionGroup {
  sessionKey: string;
  provider: string;
  sessionId: string;
  title: string;
  /** Newest match time in this session, for ordering. */
  latestTs: number | null;
  hits: SearchHit[];
}

/** Search index bookkeeping, shown in settings. */
export interface SearchIndexStatus {
  indexedSessions: number;
  totalDocs: number;
  exists: boolean;
}

/** Progress event while the index is being built. */
export interface SearchIndexProgress {
  done: number;
  total: number;
  current: string;
}

// ── Resume in terminal ───────────────────────────────────────────────────

/** Preferences for the resume launcher: one command per provider. */
export interface ResumeSettings {
  /** Provider id → program to start. Missing entries use the provider default. */
  commands: Record<string, string>;
  /** Terminal id to open; `auto` (or unset) picks the best one installed. */
  terminal?: string | null;
}

/** One terminal the launcher can open, and whether it is usable here. */
export interface TerminalStatus {
  id: string;
  label: string;
  available: boolean;
  /** True for the `auto` entry, which follows whatever is installed. */
  isDefault: boolean;
}

/** One provider's effective launcher command and how it resolves. */
export interface ProviderCommand {
  providerId: string;
  command: string;
  /** 'program' (an executable on PATH), 'alias' (a shell alias), or 'missing'. */
  kind: 'program' | 'alias' | 'missing';
}

/** What a launch reports back, so the UI can explain a degraded result. */
export interface ResumeOutcome {
  /** The command line that was launched, for display. */
  commandLine: string;
  /** Directory the terminal opened in; null when it fell back to home. */
  workingDir: string | null;
  /** The recorded working directory no longer exists. */
  cwdMissing: boolean;
  /** This app is elevated, which is why Terminal opened its own window. */
  elevated: boolean;
}

/** A conversation forked at one message. The session it came from is untouched:
 *  the backend writes a second transcript that ends at the chosen node. */
export interface ForkOutcome {
  /** The new session's id — what the CLI resumes. */
  sessionId: string;
  /** The transcript that was written. */
  sourcePath: string;
  /** Directory the original conversation ran in. */
  cwd: string | null;
  /** Records carried over, so a short fork can be reported as such. */
  messages: number;
}

// ── Update check ─────────────────────────────────────────────────────────

/** Outcome of asking GitHub for the newest release. */
export interface UpdateCheck {
  /** Version this build was compiled as. */
  currentVersion: string;
  /** Newest published version, when one could be read. */
  latestVersion: string | null;
  /** A newer version exists and the user has not skipped it. */
  hasUpdate: boolean;
  /** A newer version exists, but the user asked not to be told about it. */
  skipped: boolean;
  /** Release page to open for the download. */
  releaseUrl: string;
  releaseNotes: string | null;
  publishedAt: string | null;
  /** Unix ms the check completed. */
  checkedAt: number;
}

/** Update preferences, persisted backend-side. */
export interface UpdateSettings {
  /** Check for a new release automatically when the app starts. */
  autoCheck: boolean;
  /** Unix ms of the last check (any outcome), used to throttle auto-checks. */
  lastCheckedAt: number | null;
  /** A version the user asked not to be told about again. */
  skippedVersion: string | null;
}
