import type { Channel } from '@tauri-apps/api/core';

/** Mirrors `AppError` in src-tauri/src/error.rs. */
export type AppErrorKind =
  | 'Io'
  | 'PathOutsideWorkspace'
  | 'InvalidPath'
  | 'NotFound'
  | 'Database'
  | 'NoWorkspace'
  | 'Conflict'
  | 'Unsupported'
  | 'AlreadyExists'
  | 'Internal'
  | 'Git'
  | 'Db'
  | 'Http'
  | 'Ai';

export interface AppErrorPayload {
  kind: AppErrorKind;
  message: string;
}

export interface Workspace {
  id: number;
  root: string;
  name: string;
}

export interface RecentProject {
  id: number;
  path: string;
  name: string;
  /** Unix epoch milliseconds. */
  lastOpened: number;
}

export interface AppInfo {
  version: string;
  platform: string;
  arch: string;
}

export type EntryKind = 'file' | 'dir';

export interface DirEntry {
  name: string;
  path: string;
  kind: EntryKind;
  isSymlink: boolean;
}

export type LineEnding = 'lf' | 'crlf';

export interface FileContent {
  path: string;
  content: string;
  mtimeMs: number;
  size: number;
  readonly: boolean;
  lineEnding: LineEnding;
  bom: boolean;
}

export interface FileStat {
  exists: boolean;
  isDir: boolean;
  mtimeMs: number;
  size: number;
}

export interface QuickOpenItem {
  path: string;
  relPath: string;
  score: number;
  /** UTF-16 offsets into relPath. */
  positions: number[];
}

export interface SearchOptions {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface SearchMatch {
  path: string;
  relPath: string;
  line: number;
  column: number;
  length: number;
  preview: string;
  previewOffset: number;
}

export type SearchEvent =
  | { type: 'matches'; items: SearchMatch[] }
  | { type: 'done'; filesSearched: number; matches: number; truncated: boolean; cancelled: boolean; error: string | null };

export interface FsChangedPayload {
  paths: string[];
}

type NoArgs = Record<string, never>;

/** One project tab of the window (a page of its own). */
export interface ProjectTab {
  label: string;
  name: string;
  root: string;
  active: boolean;
}

export interface ProjectTabs {
  tabs: ProjectTab[];
  /** The label of the asking page: which tab is this page. */
  me: string;
  /** The window's Claude tab (claude.ai in a webview of its own). */
  claude?: ClaudeTabState;
}

export interface ClaudeTabState {
  /** In the tab strip. */
  open: boolean;
  /** In front of the project tabs. */
  active: boolean;
  /** Why claude.ai could not be loaded (shown with Retry). */
  error: string | null;
}

/** Where the Claude tab sits: its distance from each window edge, in CSS pixels. */
export interface ClaudeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** A download from the Claude tab finished (`claude-download`). */
export interface ClaudeDownload {
  name: string;
  ok: boolean;
}

export interface CloseCheckPayload {
  reason: 'tab' | 'window' | 'quit';
}

/** Every backend command, its arguments and its result. Single source of truth for IPC typing. */
export interface RuntimeInfo {
  id: string;
  name: string;
  status: 'found' | 'missing' | 'error';
  version: string | null;
  path: string | null;
  message: string | null;
  cached: boolean;
}

export interface RuntimeReport {
  /** The login-shell PATH used for detection (shown in "not found" hints). */
  path: string;
  fromLoginShell: boolean;
  runtimes: RuntimeInfo[];
  elapsedMs: number;
}

export interface RunTask {
  id: string;
  label: string;
  /** Exact command line typed into the terminal when the task runs. */
  command: string;
  source: string;
}

export interface TaskStarted {
  terminalId: number;
  label: string;
  command: string;
}

export interface TerminalExitPayload {
  id: number;
  code: number | null;
}

export interface RenderedMarkdown {
  html: string;
  renderMs: number;
}

// ---- Claude AI

/** Which credential Claude uses: a key saved in DevLite, the environment, or `ant auth login`. */
export type AiCredential = 'key' | 'environment' | 'signIn' | 'none';
export type AiModel = 'claude-opus-5-5' | 'claude-sonnet-5-5' | 'claude-haiku-5-5';

export interface AiStatus {
  credential: AiCredential;
  models: AiModel[];
}

export type AiApproval =
  | { kind: 'edit'; path: string; before: string | null; after: string }
  | { kind: 'command'; command: string };

export type AiEvent =
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string }
  /** Another model answers: what this reply showed so far is replaced. */
  | { type: 'fallback' }
  | { type: 'toolCall'; id: string; name: string; summary: string; approval: AiApproval | null }
  | { type: 'toolResult'; id: string; ok: boolean; summary: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens: number }
  | { type: 'done'; stop: string };

export interface AiChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface AiAttachment {
  label: string;
  text: string;
}

export interface AiChatRequest {
  id: string;
  model: AiModel;
  mode: 'ask' | 'agent';
  messages: AiChatTurn[];
  attached: AiAttachment[];
}

export interface AiEditRequest {
  id: string;
  model: AiModel;
  path: string;
  language: string;
  instruction: string;
  before: string;
  selection: string;
  after: string;
}

export interface AiCompleteRequest {
  id: string;
  model: AiModel;
  path: string;
  language: string;
  before: string;
  after: string;
}

// ---- Database (Phase 8)

export type DbKind = 'postgres' | 'mysql' | 'sqlite' | 'mongo';
export type DbTlsMode = 'disable' | 'prefer' | 'require';

/** A saved connection without its password (which lives in the OS keychain). */
export interface DbConnectionConfig {
  name: string;
  kind: DbKind;
  host: string;
  port: number | null;
  user: string;
  database: string;
  path: string;
  options: string;
  tls: DbTlsMode;
  readOnly: boolean;
  hasPassword: boolean;
}

export interface SavedDbConnection extends DbConnectionConfig {
  id: number;
}

export interface DbListing {
  connections: SavedDbConnection[];
  connected: number[];
}

export type DbPasswordChange = { kind: 'keep' } | { kind: 'clear' } | { kind: 'set'; value: string };

export interface DbConnectInfo {
  serverVersion: string;
  elapsedMs: number;
}

export interface DbResultSet {
  columns: string[];
  /** null is SQL NULL. */
  rows: (string | null)[][];
  totalRows: number;
  truncated: boolean;
  affected: number | null;
  message: string | null;
}

export interface DbQueryOutput {
  results: DbResultSet[];
  error: string | null;
  cancelled: boolean;
  timedOut: boolean;
  /** The connection was closed after this query. */
  disconnected: boolean;
  elapsedMs: number;
}

export interface DbTools {
  mongosh: string | null;
}

// ---- Resources (Phase 9)

export type ResourceKind = 'app' | 'webView' | 'terminal' | 'languageServer' | 'database' | 'other';

export interface ProcessUsage {
  pid: number;
  name: string;
  footprintBytes: number;
  /** Percent of one core since the previous sample; null on the first sample. */
  cpuPercent: number | null;
}

export interface ResourceEntry {
  kind: ResourceKind;
  id: number | null;
  label: string;
  detail: string;
  processes: ProcessUsage[];
  footprintBytes: number;
  cpuPercent: number | null;
  idle: boolean;
}

export interface ResourceReport {
  supported: boolean;
  webviewAttributed: boolean;
  entries: ResourceEntry[];
  totalFootprintBytes: number;
  totalCpuPercent: number | null;
  sampleMs: number;
}

export interface CommandMap {
  app_info: { args: NoArgs; result: AppInfo };
  mark_ready: { args: NoArgs; result: null };
  quit_app: { args: NoArgs; result: null };
  bench_log: { args: { line: string }; result: null };
  /** `newWindow`: open the chosen folder in a new window (result `null`). */
  pick_workspace: { args: { newWindow?: boolean; newTab?: boolean }; result: Workspace | null };
  open_initial_folder: { args: NoArgs; result: Workspace | null };
  open_recent_project: { args: { id: number; newWindow?: boolean; newTab?: boolean }; result: Workspace | null };
  new_window: { args: NoArgs; result: null };
  /** Asks for a parent folder, clones into it and opens the clone (`null` when cancelled or opened in a new window). */
  clone_repository: { args: { url: string; newWindow?: boolean; newTab?: boolean }; result: Workspace | null };
  project_tabs: { args: NoArgs; result: ProjectTabs };
  project_page_ready: { args: NoArgs; result: null };
  project_page_sleep: { args: NoArgs; result: boolean };
  project_tab_switch: { args: { label: string }; result: null };
  project_tab_move: { args: { label: string; to: number }; result: null };
  project_tab_close: { args: { label: string }; result: null };
  project_show_self: { args: NoArgs; result: null };
  close_check_reply: { args: { ok: boolean }; result: null };
  claude_tab_open: { args: { insets: ClaudeInsets }; result: null };
  claude_tab_close: { args: NoArgs; result: null };
  claude_tab_reload: { args: NoArgs; result: null };
  claude_tab_open_in_browser: { args: NoArgs; result: null };
  claude_tab_cover: { args: { covered: boolean }; result: null };
  claude_tab_hide: { args: NoArgs; result: null };
  close_workspace: { args: NoArgs; result: null };
  list_recent_projects: { args: NoArgs; result: RecentProject[] };
  remove_recent_project: { args: { id: number }; result: null };
  list_dir: { args: { path: string }; result: DirEntry[] };
  read_text_file: { args: { path: string }; result: FileContent };
  write_text_file: {
    args: { path: string; content: string; lineEnding: LineEnding; bom: boolean; expectedMtimeMs: number | null };
    result: FileStat;
  };
  stat_path: { args: { path: string }; result: FileStat };
  create_file: { args: { parent: string; name: string }; result: string };
  create_dir: { args: { parent: string; name: string }; result: string };
  rename_path: { args: { path: string; newName: string }; result: string };
  delete_path: { args: { path: string }; result: null };
  quick_open: { args: { query: string; limit: number }; result: QuickOpenItem[] };
  search_text: { args: { options: SearchOptions; onEvent: Channel<SearchEvent> }; result: null };
  cancel_search: { args: NoArgs; result: null };
  kv_get: { args: { key: string }; result: string | null };
  kv_set: { args: { key: string; value: string }; result: null };
  /** Null: Git is not installed. `repo` in the calls below: a `root` of these. */
  git_repos: { args: Record<string, never>; result: GitRepo[] | null };
  /** Continues or aborts the merge, rebase, cherry-pick or revert in progress. */
  git_operation: { args: { repo: string | null; abort: boolean }; result: null };
  git_status: { args: { repo: string | null }; result: GitState };
  git_stage: { args: { repo: string | null; paths: string[] }; result: null };
  /** Null: a text file with an Excel name. `sheet`: null is the one that was open when it was saved. */
  excel_read: { args: { path: string; sheet: number | null }; result: ExcelSheet | null };
  read_image_file: { args: { path: string }; result: ArrayBuffer };
  git_discard: { args: { repo: string | null; paths: string[] }; result: null };
  git_stash: { args: { repo: string | null; message: string | null }; result: null };
  git_stash_pop: { args: { repo: string | null }; result: null };
  git_stash_count: { args: { repo: string | null }; result: number };
  git_undo_last_commit: { args: { repo: string | null }; result: null };
  git_unstage: { args: { repo: string | null; paths: string[] }; result: null };
  git_commit: { args: { repo: string | null; message: string; amend: boolean }; result: GitCommitResult };
  git_push: { args: { repo: string | null }; result: GitRemoteResult };
  /** `mode`: how to join a branch and its remote when both have new commits. */
  git_pull: { args: { repo: string | null; mode?: GitPullMode }; result: GitRemoteResult };
  git_fetch: { args: { repo: string | null }; result: GitRemoteResult };
  git_branches: { args: { repo: string | null }; result: GitBranch[] };
  /** `mode`: what to do with local changes that block the switch. */
  git_checkout: { args: { repo: string | null; name: string; remote: boolean; mode?: GitCheckoutMode }; result: null };
  /** `from`: a branch or tag to start from (default: the current commit). */
  git_create_branch: { args: { repo: string | null; name: string; from?: string }; result: null };
  git_tags: { args: { repo: string | null }; result: string[] };
  http_send: { args: { request: HttpSendRequest }; result: HttpSendResponse };
  http_cancel: { args: { id: number }; result: null };
  http_pick_file: { args: Record<string, never>; result: string | null };
  resources_snapshot: { args: Record<string, never>; result: ResourceReport };
  db_list: { args: Record<string, never>; result: DbListing };
  db_save: { args: { id: number | null; config: DbConnectionConfig; password: DbPasswordChange }; result: SavedDbConnection };
  db_delete: { args: { id: number }; result: null };
  db_pick_sqlite_file: { args: Record<string, never>; result: string | null };
  db_test: { args: { id: number | null; config: DbConnectionConfig; password: DbPasswordChange }; result: DbConnectInfo };
  db_connect: { args: { id: number }; result: DbConnectInfo };
  db_disconnect: { args: { id: number }; result: null };
  db_query: { args: { id: number; script: string; maxRows: number | null; timeoutSecs: number | null }; result: DbQueryOutput };
  db_cancel: { args: { id: number }; result: boolean };
  db_tools: { args: Record<string, never>; result: DbTools };
  git_log: { args: { repo: string | null; skip: number; limit: number }; result: GitLog };
  git_commit_details: { args: { repo: string | null; hash: string }; result: GitCommitDetails };
  git_diff: {
    args: { repo: string | null; path: string; origPath: string | null; staged: boolean; conflicted: boolean };
    result: GitDiffContents;
  };
  update_check: { args: { force: boolean }; result: UpdateInfo };
  update_get: { args: { onProgress: Channel<number> }; result: null };
  update_restart: { args: NoArgs; result: null };
  image_save: { args: { doc: string; data: string }; result: string };
  image_fetch: { args: { url: string }; result: string };
  ports_list: { args: NoArgs; result: BusyPort[] };
  port_shares: { args: NoArgs; result: PortShares };
  port_share: { args: { port: number; public: boolean }; result: PortShare };
  port_unshare: { args: { port: number; public: boolean }; result: null };
  page_zoom: { args: { factor: number }; result: null };
  app_place: { args: NoArgs; result: boolean };
  app_move: { args: NoArgs; result: null };
  git_blame_file: { args: { repo: string | null; path: string; text: string | null }; result: GitFileAuthors | null };
  git_search_log: { args: { repo: string | null; words: string; limit: number }; result: GitLog };
  git_account: { args: { repo: string | null }; result: RepoAccount };
  git_account_choose: { args: { repo: string | null; login: string | null }; result: RepoAccount };
  git_identity: { args: { repo: string | null; name: string | null; email: string | null }; result: RepoAccount };
  github_accounts: { args: { repo: string | null }; result: GithubAccount[] | null };
  port_stop: { args: { port: number; pid: number; force: boolean }; result: boolean };
  opened_files: { args: NoArgs; result: string[] };
  cli_install: { args: NoArgs; result: string };
  save_text_as: { args: { name: string; content: string }; result: string | null };
  pdf_choose: { args: { name: string }; result: string | null };
  pdf_write: { args: NoArgs; result: null };
  git_apply_block: {
    args: { repo: string | null; path: string; origPath: string | null; staged: boolean; block: GitBlock };
    result: null;
  };
  git_base: { args: { repo: string | null; path: string; known: string | null }; result: GitBase };
  git_file_log: { args: { repo: string | null; path: string; skip: number; limit: number }; result: GitFileLog };
  git_commit_diff: { args: { repo: string | null; hash: string; path: string; origPath: string | null }; result: GitDiffContents };
  git_blame_line: { args: { repo: string | null; path: string; line: number; text: string | null }; result: GitLineAuthor | null };
  lsp_resolve: { args: { languageId: string; path: string }; result: LspResolution };
  lsp_start: { args: { serverId: string; root: string; onMessage: Channel<string> }; result: LspStarted };
  lsp_send: { args: { instanceId: number; message: string }; result: null };
  lsp_doc_opened: { args: { instanceId: number }; result: null };
  lsp_doc_closed: { args: { instanceId: number }; result: null };
  lsp_status: { args: Record<string, never>; result: LspInstanceStatus[] };
  lsp_stop: { args: { instanceId: number }; result: null };
  history_list: { args: { path: string }; result: FileVersion[] };
  history_read: { args: { path: string; id: number }; result: string };
  draft_set: { args: { path: string; content: string | null; mtimeMs: number }; result: null };
  draft_list: { args: Record<string, never>; result: Draft[] };
  editor_rules: { args: { path: string }; result: EditorRules | null };
  test_run: { args: { path: string; name: string | null; group: boolean }; result: TestReport };
  test_stop: { args: Record<string, never>; result: null };
  debug_start: { args: { kind: DebugKind; onMessage: Channel<string> }; result: number };
  debug_send: { args: { id: number; message: string }; result: null };
  debug_stop: { args: Record<string, never>; result: null };
  debug_build: { args: { path: string }; result: BuiltProgram[] };
  github_list: { args: { repo: string | null }; result: PullRequests };
  github_create: {
    args: { repo: string | null; title: string; body: string; head: string; base: string; draft: boolean };
    result: string;
  };
  github_checkout: { args: { repo: string | null; number: number }; result: null };
  claude_code_info: { args: Record<string, never>; result: ClaudeCodeInfo };
  claude_code_start: {
    args: { resume: string | null; chat: string | null; remote: boolean; prompt: string | null; cols: number; rows: number; onData: Channel<ArrayBuffer> };
    result: number;
  };
  claude_changes_list: { args: Record<string, never>; result: ClaudeChange[] };
  claude_changes_before: { args: { path: string }; result: ClaudeBefore };
  /** `before` null: the file as it is now. `live`: a chat is open and may be about to edit it. */
  claude_changes_settle: { args: { path: string; before: string | null; live: boolean }; result: null };
  /** False: the project is in view, so nothing was sent. */
  notify_user: { args: { title: string; body: string }; result: boolean };
  terminal_watch: { args: { on: boolean }; result: null };
  ai_commit_message: { args: { id: string; model: string; repo: string | null }; result: string | null };
  check_run: { args: { tool: CheckTool; path: string | null }; result: CheckResult };
  format_prettier: { args: { path: string; text: string }; result: string | null };
  markdown_render: { args: { text: string; path: string | null }; result: RenderedMarkdown };
  ai_status: { args: NoArgs; result: AiStatus };
  ai_set_key: { args: { key: string }; result: AiStatus };
  ai_clear_key: { args: NoArgs; result: AiStatus };
  ai_chat: { args: { request: AiChatRequest; onEvent: Channel<AiEvent> }; result: null };
  ai_edit: { args: { request: AiEditRequest; onEvent: Channel<AiEvent> }; result: string | null };
  ai_complete: { args: { request: AiCompleteRequest }; result: string | null };
  ai_cancel: { args: { id: string }; result: null };
  ai_decide: { args: { id: string; toolId: string; approved: boolean }; result: null };
  open_external: { args: { url: string }; result: null };
  terminal_create: {
    args: { cwd: string | null; beside: number | null; cols: number; rows: number; suggest: string | null; onData: Channel<ArrayBuffer> };
    result: number;
  };
  terminal_write: { args: { id: number; data: string }; result: null };
  terminal_resize: { args: { id: number; cols: number; rows: number }; result: null };
  terminal_find_file: { args: { id: number; path: string }; result: string | null };
  terminal_history: { args: Record<string, never>; result: string[] };
  reveal_path: { args: { path: string }; result: null };
  terminal_busy: { args: { id: number }; result: boolean };
  terminal_close: { args: { id: number }; result: null };
  runtime_list: { args: { refresh: boolean }; result: RuntimeReport };
  task_list: { args: { file: string | null }; result: RunTask[] };
  task_run: {
    args: { taskId: string; file: string | null; cols: number; rows: number; suggest: string | null; onData: Channel<ArrayBuffer> };
    result: TaskStarted;
  };
}

export type CommandName = keyof CommandMap;

export interface LspResolution {
  serverId: string | null;
  root: string | null;
  available: boolean;
  reason: string | null;
  initializationOptions: unknown;
  configFile: string;
}

export interface LspStarted {
  instanceId: number;
  alreadyRunning: boolean;
}

export interface LspInstanceStatus {
  id: number;
  serverId: string;
  root: string;
  pid: number;
  openDocuments: number;
  uptimeSecs: number;
  idleShutdownInSecs: number | null;
}

export interface LspExitPayload {
  instanceId: number;
  code: number | null;
  expected: boolean;
  stderrTail: string;
}

export type CheckTool = 'eslint' | 'tsc';

export interface CheckDiagnostic {
  path: string;
  /** 1-based. */
  line: number;
  column: number;
  endLine: number | null;
  endColumn: number | null;
  severity: 'error' | 'warning';
  message: string;
  code: string | null;
}

export interface CheckResult {
  tool: CheckTool;
  root: string;
  diagnostics: CheckDiagnostic[];
  exitCode: number | null;
  elapsedMs: number;
  output: string;
}

/** A repository of the project: its folder's own, or one in a folder below it. */
export interface GitRepo {
  root: string;
  name: string;
  /** Null: detached HEAD. */
  branch: string | null;
}

export interface GitBranchInfo {
  head: string | null;
  oid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
}

export type GitEntryKind = 'ordinary' | 'renamed' | 'copied' | 'unmerged' | 'untracked' | 'ignored';

export interface GitStatusEntry {
  /** Relative to the repository root, `/`-separated. */
  path: string;
  origPath: string | null;
  kind: GitEntryKind;
  /** Porcelain v2 letters: ". M T A D R C U ?" ("." = unchanged). */
  index: string;
  worktree: string;
  submodule: boolean;
}

export interface GitStatus {
  repoRoot: string;
  branch: GitBranchInfo;
  entries: GitStatusEntry[];
  truncated: boolean;
  operation: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | null;
  elapsedMs: number;
}

export type GitState = { kind: 'noGit' } | { kind: 'noRepo' } | { kind: 'repo'; status: GitStatus };

export interface GitCommitResult {
  oid: string;
  summary: string;
}

export interface GitRemoteResult {
  message: string;
}

/** API testing tool: one request as Rust sends it (variables and auth already applied). */
export interface HttpSendRequest {
  id: number;
  method: string;
  url: string;
  headers: [string, string][];
  body: { kind: 'none' } | { kind: 'text'; text: string } | { kind: 'multipart'; parts: { name: string; value: string; file?: string }[] };
  /** 0: no timeout. */
  timeoutMs: number;
  followRedirects: boolean;
  verifyTls: boolean;
}

export interface HttpSendResponse {
  status: number;
  statusText: string;
  headers: [string, string][];
  /** Text, or base64 for images; empty for other binary bodies. */
  body: string;
  encoding: 'text' | 'base64' | 'binary';
  size: number;
  truncated: boolean;
  timeMs: number;
}

export type GitPullMode = 'merge' | 'rebase';
export type GitCheckoutMode = 'stash' | 'migrate' | 'force';

export interface GitBranch {
  name: string;
  remote: boolean;
  oid: string;
  upstream: string | null;
  current: boolean;
  committedUnix: number;
}

/** How a cell looks; only what differs from a plain one. */
export interface ExcelLook {
  bold?: true;
  italic?: true;
  underline?: true;
  strike?: true;
  /** Tenths of a point, when it is not the normal size. */
  size?: number;
  /** `#rrggbb`. Without: the normal colour of text. */
  color?: string;
  fill?: string;
  /** Without: left, and at the bottom. */
  across?: 'center' | 'right';
  down?: 'top' | 'center';
  wrap?: true;
  indent?: number;
  /** Top, right, bottom, left. */
  edges?: ({ width: number; line: 'solid' | 'double' | 'dotted' | 'dashed'; color?: string } | null)[];
}

/** First row, first column, last row, last column. Rows are from 1, columns from 0. */
export type ExcelRange = [top: number, left: number, bottom: number, right: number];

/** One sheet of an Excel workbook. */
export interface ExcelSheet {
  /** The visible sheets, and which of them this is. */
  names: string[];
  shown: number;
  /** Only rows with something in them, each up to its last filled cell. */
  rows: string[][];
  /** For each of them, which of `looks` its cells have. May end before the row does. */
  styles: number[][];
  /** The first is a plain cell. */
  looks: ExcelLook[];
  /** The number of each row in Excel. */
  lines: number[];
  width: number;
  /** Rows or columns were left out. */
  more: boolean;
  /** Per column of dates or money: what its rows sort by. */
  keys: { column: number; dates: boolean; values: (number | null)[] }[];
  /** From and to, and the width in characters: 0 is hidden. */
  columns: [from: number, to: number, width: number][];
  /** Rows with a height of their own, in points: 0 is hidden. */
  heights: [row: number, height: number][];
  usualWidth: number | null;
  usualHeight: number | null;
  merged: ExcelRange[];
  /** Rows and columns that stay in place. */
  frozen: [rows: number, columns: number];
  /** The row with the filter buttons. */
  filter: number | null;
  noGrid: boolean;
  formulas: [row: number, column: number, text: string][];
  links: [row: number, column: number, address: string][];
}

export type GitDiffSide = 'missing' | 'binary' | 'tooLarge' | { text: string };

export interface GitDiffContents {
  original: GitDiffSide;
  modified: GitDiffSide;
  originalLabel: string;
  modifiedLabel: string;
}


/** The newest published release; `latest` is null while there is none. */
export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  url: string | null;
  /** The installer for this computer, when the release has one. */
  download: string | null;
  /** DevLite can install it by itself. */
  installs: boolean;
}

/** A port others can reach. */
export interface PortShare {
  port: number;
  /** Anyone with the link; otherwise only devices on the same network. */
  public: boolean;
  url: string;
}

export interface PortShares {
  shares: PortShare[];
  /** Public links can be made: `cloudflared` is installed. */
  canPublish: boolean;
}

/** The GitHub account and the name one repository uses. */
export interface RepoAccount {
  /** "owner/name", when a remote is on github.com. */
  github: string | null;
  /** The account chosen for it; null: this computer's own choice. */
  login: string | null;
  name: string | null;
  email: string | null;
  /** Name and address are set for this repository alone. */
  ownIdentity: boolean;
}

export interface GithubAccount {
  login: string;
  /** The one used where none is chosen. */
  active: boolean;
  /** May push to the repository; null when GitHub could not say. */
  canPush: boolean | null;
}

/** A program that listens on a port. */
export interface BusyPort {
  port: number;
  pid: number;
  name: string;
  command: string;
  folder: string | null;
  /** Part of the system, or DevLite itself: never stopped. */
  system: boolean;
}

/** One changed block, as shown. Lines count from 0; ends are exclusive. */
export interface GitBlock {
  oldFrom: number;
  oldTo: number;
  newFrom: number;
  newTo: number;
  oldLines: string[];
  newLines: string[];
}

/** The staged text of a file. `same`: still the version asked with. */
export type GitBase = { kind: 'same' } | { kind: 'none' } | { kind: 'text'; oid: string; text: string };

export interface GitFileCommit extends GitLogCommit {
  /** The file in that commit: it may have had another name. */
  file: GitCommitFile;
}

export interface GitFileLog {
  commits: GitFileCommit[];
  hasMore: boolean;
}

export interface GitLineAuthor {
  hash: string;
  author: string;
  /** Unix seconds. */
  time: number;
  summary: string;
  /** The file's name in that commit, and before it. */
  path: string;
  origPath: string | null;
}

/** Who last changed each line of a file. */
export interface GitFileAuthors {
  commits: GitLineAuthor[];
  /** For each line, its place in `commits`; -1 for a line that is not committed. */
  lines: number[];
}

export interface GitLogCommit {
  hash: string;
  parents: string[];
  author: string;
  /** Author date, Unix seconds. */
  time: number;
  /** Full decorations: "HEAD -> refs/heads/main", "refs/remotes/origin/main", "tag: refs/tags/v1". */
  refs: string[];
  subject: string;
}

export interface GitLog {
  commits: GitLogCommit[];
  hasMore: boolean;
}

export interface GitCommitFile {
  status: string;
  path: string;
  origPath: string | null;
}

export interface GitCommitDetails {
  hash: string;
  parents: string[];
  author: string;
  authorEmail: string;
  authorTime: number;
  committer: string;
  commitTime: number;
  message: string;
  files: GitCommitFile[];
  truncated: boolean;
}

/** A file's text at one save. `id`: when, in milliseconds. */
export interface FileVersion {
  id: number;
  size: number;
}

/** Text that was not saved when DevLite ended. `mtimeMs`: of the file it was typed over. */
export interface Draft {
  path: string;
  content: string;
  mtimeMs: number;
}

/** What a project's .editorconfig says about one file. */
export interface EditorRules {
  indent: string | null;
  tabSize: number | null;
  lineEnding: LineEnding | null;
  trimTrailing: boolean | null;
  finalNewline: boolean | null;
}

export type TestRunner = 'vitest' | 'jest' | 'node' | 'pytest' | 'cargo' | 'go';

export interface TestReport {
  runner: TestRunner;
  command: string;
  cwd: string;
  code: number | null;
  /** What the runner wrote for programs to read. */
  report: string | null;
  output: string;
}

export type DebugKind = 'node' | 'python' | 'lldb';

export interface DebugEndPayload {
  id: number;
  code: number | null;
  stderr: string;
}

export interface BuiltProgram {
  name: string;
  path: string;
}

export interface PullRequest {
  number: number;
  title: string;
  author: string;
  head: string;
  base: string;
  draft: boolean;
  url: string;
  updatedAt: string;
  review: 'approved' | 'changes' | 'waiting' | null;
  checks: 'passed' | 'failed' | 'running' | null;
}

export type PullRequests =
  | { kind: 'noGh' }
  | { kind: 'notSignedIn' }
  | { kind: 'notGitHub' }
  | { kind: 'list'; items: PullRequest[]; defaultBranch: string };

export interface ClaudeCodeChat {
  id: string;
  title: string;
  timeMs: number;
}

/** A file Claude Code changed; `before`: what is known of it from before. */
export interface ClaudeChange {
  path: string;
  timeMs: number;
  before: 'text' | 'new' | 'none';
  deleted: boolean;
}
export type ClaudeBefore = { kind: 'text'; text: string } | { kind: 'new' } | { kind: 'none' };
/** `terminal-idle`: a command ended while the user was elsewhere. */
export interface TerminalIdlePayload {
  id: number;
  name: string;
}

export interface ClaudeCodeInfo {
  installed: boolean;
  chats: ClaudeCodeChat[];
}
