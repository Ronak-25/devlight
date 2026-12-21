/**
 * Language-server sessions: one per (server, project root), shared by every open document of
 * its languages. Rust owns the processes (spawn, idle shutdown, kill); this module owns the
 * protocol and wires features into the editor.
 */
import { setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import type { EditorView } from '@codemirror/view';
import { fsService } from '../../services/fs';
import { lspService } from '../../services/lsp';
import { notify, notifyError } from '../../stores/notify';
import { setBottomView } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import type { CheckTool, LspExitPayload } from '../../types/ipc';
import { baseName } from '../../utils/path';
import { openFile, setDocLspExtension, updateDocPanes } from '../editor/editorActions';
import { useEditorStore } from '../editor/editorStore';
import { docs, onDocEvent, views, type DocEvent } from '../editor/registry';
import { LspClient } from './client';
import { lspFeatures } from './features';
import {
  clearOrigin,
  problemsFor,
  replaceOrigin,
  setDocServer,
  setProblems,
  setProgress,
  useLspStore,
  type Problem,
  type ReferenceItem,
  type Severity,
} from './lspStore';
import {
  isObject,
  lspLanguageId,
  offsetToPosition,
  pathToUri,
  positionToOffset,
  textEditsToChanges,
  uriToPath,
  type Location,
  type LocationLink,
  type PublishDiagnosticsParams,
  type TextEdit,
} from './protocol';

const MAX_RESTARTS = 3;
const PRETTIER_LANGUAGES = new Set([
  'javascript', 'jsx', 'typescript', 'tsx', 'css', 'scss', 'less', 'json', 'markdown', 'yaml', 'html', 'vue', 'graphql',
]);

interface Session {
  key: string;
  serverId: string;
  root: string;
  initializationOptions: unknown;
  instanceId: number | null;
  client: LspClient | null;
  ready: Promise<boolean>;
  /** Documents attached (didOpen sent or queued). */
  docs: Set<string>;
  restarts: number;
  /** True once `initialize` succeeded. */
  initialized: boolean;
  /** Set when the process exited before it finished initializing. */
  startupExit: LspExitPayload | null;
  /** Progress titles by token. */
  progress: Map<string, string>;
}

const sessions = new Map<string, Session>();
/** Document → session key. */
const attached = new Map<string, string>();
/** Bumped per path so a slow resolve for an old language/open is dropped. */
const attachToken = new Map<string, number>();

function stderrTail(p: LspExitPayload): string {
  return p.stderrTail
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('WARNING:'))
    .slice(-5)
    .join('\n');
}

const SEVERITY: Readonly<Record<number, Severity>> = { 1: 'error', 2: 'warning', 3: 'info', 4: 'hint' };

function origin(session: Session): string {
  return `lsp:${session.serverId}`;
}

// ---------------------------------------------------------------------------------------------
// Diagnostics → editor

/** Pushes every origin's problems for `path` into its editor states. */
export function refreshEditorDiagnostics(path: string): void {
  const rec = docs.get(path);
  if (!rec) return;
  const list = problemsFor(useLspStore.getState(), path);
  updateDocPanes(path, (state) => {
    const doc = state.doc;
    const diags: CmDiagnostic[] = list.map((p) => {
      const from = positionToOffset(doc, { line: p.line, character: p.character });
      const to = Math.max(from, positionToOffset(doc, { line: p.endLine, character: p.endCharacter }));
      return {
        from,
        to,
        severity: p.severity === 'hint' ? 'hint' : p.severity,
        message: p.message,
        source: p.code ? `${p.source} (${p.code})` : p.source,
      };
    });
    return setDiagnostics(state, diags);
  });
}

function onPublishDiagnostics(session: Session, params: PublishDiagnosticsParams): void {
  const path = uriToPath(params.uri);
  if (!path) return;
  const list: Problem[] = params.diagnostics.map((d) => ({
    path,
    line: d.range.start.line,
    character: d.range.start.character,
    endLine: d.range.end.line,
    endCharacter: d.range.end.character,
    severity: SEVERITY[d.severity ?? 1] ?? 'error',
    message: d.message,
    source: d.source ?? session.serverId,
    code: d.code === undefined ? null : String(d.code),
  }));
  setProblems(origin(session), path, list);
  refreshEditorDiagnostics(path);
}

function onProgress(session: Session, params: unknown): void {
  if (!isObject(params) || !isObject(params['value'])) return;
  const token = String(params['token']);
  const v = params['value'];
  if (v['kind'] === 'end') session.progress.delete(token);
  else {
    const title = typeof v['title'] === 'string' ? v['title'] : (session.progress.get(token) ?? '').split(' · ')[0] ?? '';
    const pct = typeof v['percentage'] === 'number' ? ` ${Math.round(v['percentage'])}%` : '';
    const msg = typeof v['message'] === 'string' ? ` · ${v['message']}` : '';
    session.progress.set(token, `${title}${pct}${msg}`.trim());
  }
  const latest = [...session.progress.values()].pop() ?? null;
  setProgress(session.key, latest ? `${session.serverId}: ${latest}` : null);
}

// ---------------------------------------------------------------------------------------------
// Sessions

function startSession(session: Session): void {
  session.ready = (async () => {
    const client = new LspClient(
      {
        send: (json) => {
          if (session.instanceId === null) return Promise.reject(new Error('not started'));
          return lspService.send(session.instanceId, json);
        },
      },
      {
        onNotification: (method, params) => {
          if (method === 'textDocument/publishDiagnostics') onPublishDiagnostics(session, params as PublishDiagnosticsParams);
          else if (method === '$/progress') onProgress(session, params);
          else if (method === 'window/showMessage' && isObject(params) && params['type'] === 1)
            notify(`${session.serverId}: ${String(params['message'])}`, 'error');
        },
      },
      session.root,
      session.initializationOptions,
    );
    session.client = client;
    try {
      let started = await lspService.start(session.serverId, session.root, (json) => client.receive(json));
      if (started.alreadyRunning) {
        // A server from before a WebView reload: its channel is gone, so start a fresh one.
        await lspService.stop(started.instanceId);
        started = await lspService.start(session.serverId, session.root, (json) => client.receive(json));
      }
      session.instanceId = started.instanceId;
      await client.initialize();
      session.initialized = true;
    } catch (e) {
      client.dispose();
      if (session.instanceId !== null) void lspService.stop(session.instanceId).catch(() => undefined);
      session.instanceId = null;
      sessions.delete(session.key);
      // Prefer what the server itself printed (e.g. "jdtls requires at least Java 21").
      const tail = session.startupExit ? stderrTail(session.startupExit) : '';
      const detail = tail || (e instanceof Error ? e.message : String(e));
      for (const path of session.docs) {
        attached.delete(path);
        setDocServer(path, { serverId: session.serverId, state: 'crashed', detail });
      }
      notify(`Could not start ${session.serverId}: ${detail}`, 'error');
      return false;
    }
    for (const path of session.docs) openOnServer(session, path);
    return true;
  })();
}

function openOnServer(session: Session, path: string): void {
  const rec = docs.get(path);
  const client = session.client;
  // Already open: a document attached while the server was starting is opened by startSession.
  if (!rec || !client || session.instanceId === null || client.isOpen(path)) return;
  client.didOpen(path, lspLanguageId(rec.config.languageId), rec.latest.doc);
  void lspService.docOpened(session.instanceId).catch(() => undefined);
  setDocLspExtension(path, lspFeatures(client, path, { goToDefinition, findReferences, format: formatView }));
  setDocServer(path, { serverId: session.serverId, state: 'ready', detail: session.root });
}

async function attach(path: string): Promise<void> {
  const token = (attachToken.get(path) ?? 0) + 1;
  attachToken.set(path, token);
  const rec = docs.get(path);
  if (!rec || rec.config.large) return;
  let res;
  try {
    res = await lspService.resolve(rec.config.languageId, path);
  } catch {
    return;
  }
  if (attachToken.get(path) !== token || !docs.has(path)) return;
  if (!res.serverId || !res.root) {
    setDocServer(path, null);
    return;
  }
  if (!res.available) {
    setDocServer(path, { serverId: res.serverId, state: 'missing', detail: `${res.reason ?? 'not found'} · configure in ${res.configFile}` });
    return;
  }
  const key = `${res.serverId}\u0000${res.root}`;
  let session = sessions.get(key);
  attached.set(path, key);
  if (!session) {
    session = {
      key,
      serverId: res.serverId,
      root: res.root,
      initializationOptions: res.initializationOptions,
      instanceId: null,
      client: null,
      ready: Promise.resolve(false),
      docs: new Set([path]),
      restarts: 0,
      initialized: false,
      startupExit: null,
      progress: new Map(),
    };
    sessions.set(key, session);
    setDocServer(path, { serverId: res.serverId, state: 'starting', detail: res.root });
    startSession(session);
    return;
  }
  session.docs.add(path);
  if (await session.ready) {
    if (attached.get(path) === key && docs.has(path)) openOnServer(session, path);
  } else {
    setDocServer(path, { serverId: res.serverId, state: 'starting', detail: res.root });
  }
}

function detach(path: string, keepStatus = false): void {
  attachToken.set(path, (attachToken.get(path) ?? 0) + 1);
  const key = attached.get(path);
  attached.delete(path);
  if (!keepStatus) setDocServer(path, null);
  if (!key) return;
  const session = sessions.get(key);
  if (!session) return;
  session.docs.delete(path);
  if (session.client?.isOpen(path)) {
    session.client.didClose(path);
    if (session.instanceId !== null) void lspService.docClosed(session.instanceId).catch(() => undefined);
  }
  setProblems(origin(session), path, []);
  if (docs.has(path)) {
    setDocLspExtension(path, []);
    refreshEditorDiagnostics(path);
  }
}

function sessionFor(path: string): Session | undefined {
  const key = attached.get(path);
  return key ? sessions.get(key) : undefined;
}

/** Applies one document event (called in order by lspEntry). */
export function handleDocEvent(e: DocEvent): void {
  switch (e.type) {
    case 'opened':
      void attach(e.path);
      break;
    case 'closed':
      detach(e.path);
      break;
    case 'language':
      detach(e.path);
      void attach(e.path);
      break;
    case 'edited':
      sessionFor(e.path)?.client?.didChange(e.path, e.changes, e.before);
      break;
    case 'replaced': {
      const rec = docs.get(e.path);
      if (rec) sessionFor(e.path)?.client?.didReplace(e.path, rec.latest.doc);
      break;
    }
    case 'saved':
      sessionFor(e.path)?.client?.didSave(e.path);
      break;
  }
}

let initialized = false;

/** Subscribes directly (tests). The app uses lspEntry.initLsp, which loads this module lazily. */
export function initLsp(): void {
  if (initialized) return;
  initialized = true;
  onDocEvent(handleDocEvent);
}

/** Called for the backend's `lsp-exit` event (idle shutdown, crash, folder closed). */
export function handleLspExit(payload: LspExitPayload): void {
  const session = [...sessions.values()].find((s) => s.instanceId === payload.instanceId);
  if (!session) return;
  if (!session.initialized && !payload.expected) {
    // Died while starting: a restart would fail the same way. startSession reports it.
    session.startupExit = payload;
    session.client?.dispose();
    return;
  }
  session.client?.dispose();
  session.client = null;
  session.instanceId = null;
  setProgress(session.key, null);
  clearOrigin(origin(session));
  session.initialized = false;
  const paths = [...session.docs];
  for (const p of paths) if (docs.has(p)) setDocLspExtension(p, []);
  for (const p of paths) refreshEditorDiagnostics(p);
  if (payload.expected || paths.length === 0) {
    sessions.delete(session.key);
    for (const p of paths) {
      attached.delete(p);
      setDocServer(p, { serverId: session.serverId, state: 'stopped', detail: 'Stopped' });
    }
    return;
  }
  // Crash: restart with backoff (1 s, 2 s, 4 s), then give up.
  if (session.restarts >= MAX_RESTARTS) {
    sessions.delete(session.key);
    const tail = stderrTail(payload);
    for (const p of paths) {
      attached.delete(p);
      setDocServer(p, { serverId: session.serverId, state: 'crashed', detail: tail || `exit code ${payload.code ?? '?'}` });
    }
    notify(`${session.serverId} stopped responding after ${MAX_RESTARTS} restarts.${tail ? `\n${tail}` : ''}`, 'error');
    return;
  }
  const delay = 1000 * 2 ** session.restarts;
  session.restarts += 1;
  for (const p of paths) setDocServer(p, { serverId: session.serverId, state: 'starting', detail: `Restarting after a crash (${session.restarts}/${MAX_RESTARTS})` });
  session.ready = new Promise((resolve) => {
    setTimeout(() => {
      if (sessions.get(session.key) !== session) return resolve(false);
      startSession(session);
      void session.ready.then(resolve);
    }, delay);
  });
}

/** Restarts the server for the active document (status-bar action). */
export async function restartServerFor(path: string): Promise<void> {
  const session = sessionFor(path);
  if (session?.instanceId != null) {
    const paths = [...session.docs];
    for (const p of paths) detach(p);
    await lspService.stop(session.instanceId).catch(() => undefined);
    for (const p of paths) void attach(p);
  } else {
    await attach(path);
  }
}

// ---------------------------------------------------------------------------------------------
// Commands

function pathOfView(view: EditorView): string | null {
  for (const [path, key] of attached) {
    const rec = docs.get(path);
    if (rec && [...rec.states.values()].some((st) => st.doc === view.state.doc) && sessions.has(key)) return path;
  }
  return null;
}

function normalizeLocations(result: Location | Location[] | LocationLink[] | null): Location[] {
  if (!result) return [];
  const list = Array.isArray(result) ? result : [result];
  return list.map((l) => ('targetUri' in l ? { uri: l.targetUri, range: l.targetSelectionRange } : l));
}

async function revealLocation(loc: Location): Promise<void> {
  const path = uriToPath(loc.uri);
  if (!path) {
    notify(`The definition is in ${loc.uri}, which DevLite cannot open.`);
    return;
  }
  try {
    await openFile(path, { line: loc.range.start.line + 1, column: loc.range.start.character });
  } catch (e) {
    notifyError(`Could not open ${baseName(path)} (it may be outside the open folder)`, e);
  }
}

export async function goToDefinition(view: EditorView): Promise<void> {
  const path = pathOfView(view);
  const session = path ? sessionFor(path) : undefined;
  if (!path || !session?.client?.capabilities.definitionProvider) return;
  try {
    const result = await session.client.request<Location | Location[] | LocationLink[] | null>('textDocument/definition', {
      textDocument: { uri: pathToUri(path) },
      position: offsetToPosition(view.state.doc, view.state.selection.main.head),
    });
    const locs = normalizeLocations(result);
    if (locs.length === 0) notify('No definition found.');
    else if (locs.length === 1 && locs[0]) await revealLocation(locs[0]);
    else await showReferences('Definitions', locs);
  } catch (e) {
    notifyError('Go to definition failed', e);
  }
}

export async function findReferences(view: EditorView): Promise<void> {
  const path = pathOfView(view);
  const session = path ? sessionFor(path) : undefined;
  if (!path || !session?.client?.capabilities.referencesProvider) return;
  const head = view.state.selection.main.head;
  const word = view.state.wordAt(head);
  try {
    const locs = await session.client.request<Location[] | null>(
      'textDocument/references',
      {
        textDocument: { uri: pathToUri(path) },
        position: offsetToPosition(view.state.doc, head),
        context: { includeDeclaration: true },
      },
      { timeoutMs: 30_000 },
    );
    await showReferences(`References to ${word ? view.state.sliceDoc(word.from, word.to) : 'symbol'}`, locs ?? []);
  } catch (e) {
    notifyError('Find references failed', e);
  }
}

const MAX_PREVIEW_FILES = 40;

async function showReferences(title: string, locs: Location[]): Promise<void> {
  const lines = new Map<string, string[] | null>();
  const items: ReferenceItem[] = [];
  for (const loc of locs.slice(0, 2000)) {
    const path = uriToPath(loc.uri);
    if (!path) continue;
    if (!lines.has(path)) {
      const rec = docs.get(path);
      if (rec) lines.set(path, rec.latest.doc.toJSON());
      else if (lines.size < MAX_PREVIEW_FILES) {
        try {
          lines.set(path, (await fsService.read(path)).content.split(/\r\n|\r|\n/));
        } catch {
          lines.set(path, null);
        }
      } else lines.set(path, null);
    }
    const text = lines.get(path)?.[loc.range.start.line] ?? '';
    items.push({ path, line: loc.range.start.line, character: loc.range.start.character, preview: text.trim().slice(0, 200) });
  }
  useLspStore.setState({ references: { title, items } });
  showBottom('references');
}

function showBottom(view: 'problems' | 'references'): void {
  setBottomView(view);
  const layout = useLayoutStore.getState();
  if (!layout.visible.bottom) layout.toggle('bottom');
}

/** Prettier from the project when it has one, else the language server's formatter, else bundled Prettier. */
export async function formatView(view: EditorView): Promise<void> {
  const path = pathOfView(view) ?? activePath();
  const rec = path ? docs.get(path) : undefined;
  if (!path || !rec || rec.config.readonly) return;
  const before = view.state.doc;
  try {
    if (PRETTIER_LANGUAGES.has(rec.config.languageId)) {
      const formatted = await lspService.prettier(path, before.toString());
      if (formatted !== null) {
        if (view.state.doc !== before) return; // edited meanwhile: don't clobber
        applyMinimalReplace(view, formatted);
        return;
      }
    }
    const session = sessionFor(path);
    const unit = rec.config.indent.unit;
    if (!session?.client?.capabilities.documentFormattingProvider) {
      // Neither the project's Prettier nor a language server: the Prettier bundled with DevLite.
      const { formatBundled } = await import('../format/bundledPrettier');
      const formatted = await formatBundled(before.toString(), rec.config.languageId, path, {
        tabWidth: unit === '\t' ? rec.config.indent.tabSize : unit.length,
        useTabs: unit === '\t',
      });
      if (formatted === null) {
        notify(`No formatter for ${rec.config.languageId}: install a language server for it.`);
        return;
      }
      if (view.state.doc !== before) return; // edited meanwhile: don't clobber
      applyMinimalReplace(view, formatted);
      return;
    }
    const edits = await session.client.request<TextEdit[] | null>('textDocument/formatting', {
      textDocument: { uri: pathToUri(path) },
      options: { tabSize: unit === '\t' ? rec.config.indent.tabSize : unit.length, insertSpaces: unit !== '\t' },
    });
    if (view.state.doc !== before || !edits?.length) return;
    view.dispatch({ changes: textEditsToChanges(before, edits), userEvent: 'format' });
  } catch (e) {
    notifyError('Format failed', e);
  }
}

/** Replaces only the region that differs, so the cursor and undo stay sensible. */
function applyMinimalReplace(view: EditorView, next: string): void {
  const cur = view.state.doc.toString();
  if (cur === next) return;
  let start = 0;
  const max = Math.min(cur.length, next.length);
  while (start < max && cur.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endCur = cur.length;
  let endNext = next.length;
  while (endCur > start && endNext > start && cur.charCodeAt(endCur - 1) === next.charCodeAt(endNext - 1)) {
    endCur--;
    endNext--;
  }
  view.dispatch({ changes: { from: start, to: endCur, insert: next.slice(start, endNext) }, userEvent: 'format' });
}

/** Format Document (⇧⌥F) on the focused editor, from anywhere (no language server needed). */
export async function formatActive(): Promise<void> {
  const view = views.get(useEditorStore.getState().focused);
  if (!view || !activePath()) {
    notify('Open a file to format it.');
    return;
  }
  await formatView(view);
}

function activePath(): string | null {
  const s = useEditorStore.getState();
  return s.panes[s.focused]?.active ?? null;
}

/** Runs ESLint / tsc from the project on explicit request and lists the results. */
export async function runCheck(tool: CheckTool, scope: 'file' | 'project'): Promise<void> {
  const path = scope === 'file' ? activePath() : null;
  if (scope === 'file' && !path) {
    notify('Open a file first.');
    return;
  }
  const label = tool === 'eslint' ? `ESLint${scope === 'file' && path ? ` · ${baseName(path)}` : ''}` : 'tsc --noEmit';
  useLspStore.setState({ checkRunning: label });
  showBottom('problems');
  try {
    const result = await lspService.check(tool, path);
    const byPath: Record<string, Problem[]> = {};
    for (const d of result.diagnostics) {
      const line = Math.max(0, d.line - 1);
      const character = Math.max(0, d.column - 1);
      (byPath[d.path] ??= []).push({
        path: d.path,
        line,
        character,
        endLine: d.endLine !== null ? d.endLine - 1 : line,
        endCharacter: d.endColumn !== null ? d.endColumn - 1 : character,
        severity: d.severity,
        message: d.message,
        source: tool,
        code: d.code,
      });
    }
    const previous = Object.keys(useLspStore.getState().problems[tool] ?? {});
    if (scope === 'file' && path) setProblems(tool, path, byPath[path] ?? []);
    else replaceOrigin(tool, byPath);
    for (const p of new Set([...previous, ...Object.keys(byPath)])) refreshEditorDiagnostics(p);
    const n = result.diagnostics.length;
    useLspStore.setState({
      lastCheck: {
        tool: label,
        summary: `${label}: ${n === 0 ? 'no problems' : `${n} problem${n === 1 ? '' : 's'}`} · ${(result.elapsedMs / 1000).toFixed(1)} s`,
        output: n === 0 && result.exitCode !== 0 ? result.output : '',
      },
    });
  } catch (e) {
    notifyError(`${label} failed`, e);
  } finally {
    useLspStore.setState({ checkRunning: null });
  }
}

export function clearCheckProblems(): void {
  const st = useLspStore.getState();
  const paths = new Set([...Object.keys(st.problems['eslint'] ?? {}), ...Object.keys(st.problems['tsc'] ?? {})]);
  clearOrigin('eslint');
  clearOrigin('tsc');
  useLspStore.setState({ lastCheck: null });
  for (const p of paths) refreshEditorDiagnostics(p);
}

export async function revealProblem(p: { path: string; line: number; character: number }): Promise<void> {
  await revealLocation({ uri: pathToUri(p.path), range: { start: { line: p.line, character: p.character }, end: { line: p.line, character: p.character } } });
}

/** For tests. */
export function _sessionsForTest(): ReadonlyMap<string, Session> {
  return sessions;
}

/** For tests: forget every session (the backend is mocked). */
export function _resetForTest(): void {
  for (const s of sessions.values()) s.client?.dispose();
  sessions.clear();
  attached.clear();
  attachToken.clear();
}
