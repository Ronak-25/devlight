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
import { openContextMenu, type MenuItem } from '../../components/ContextMenu';
import { askText } from '../../stores/dialog';
import { baseName } from '../../utils/path';
import { openFile, setDocLspExtension, updateDocPanes } from '../editor/editorActions';
import { useEditorStore } from '../editor/editorStore';
import type { FileSymbol } from '../palette/symbols';
import { docs, onDocEvent, shown, views, type DocEvent } from '../editor/registry';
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
  type CodeAction,
  type Command,
  type Diagnostic,
  type Range,
  type TextEdit,
  type WorkspaceEdit,
} from './protocol';
import { applyWorkspaceEdit, reportEdit } from './workspaceEdit';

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
  /** Problems as the server sent them: it wants them back when asked for fixes. */
  raw: Map<string, Diagnostic[]>;
  /** While a quick fix runs: takes the edit the server sends for it. */
  onEdit: ((edit: WorkspaceEdit) => Promise<void>) | null;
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
  const fixes = Boolean(sessionFor(path)?.client?.capabilities.codeActionProvider) && !rec.config.readonly;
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
        ...(fixes ? { actions: [{ name: 'Quick Fix (⌘.)', apply: (view: EditorView, at: number) => void quickFix(view, at) }] } : {}),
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
  if (params.diagnostics.length > 0) session.raw.set(path, params.diagnostics);
  else session.raw.delete(path);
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
        onApplyEdit: async (edit) => {
          if (!session.onEdit) return { applied: false, failureReason: 'not asked for' };
          try {
            await session.onEdit(edit);
            return { applied: true };
          } catch (e) {
            return { applied: false, failureReason: e instanceof Error ? e.message : String(e) };
          }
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
      const again = [...session.docs];
      notify(`Could not start ${session.serverId}: ${detail}`, 'error', [{ label: 'Retry', run: () => again.forEach((p) => void attach(p)) }]);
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
  setDocLspExtension(path, lspFeatures(client, path, { goToDefinition, findReferences, format: formatView, rename: renameSymbol, quickFix }));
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
      raw: new Map(),
      onEdit: null,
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
  session.raw.delete(path);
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
  session.raw.clear();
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
    notify(`${session.serverId} stopped responding after ${MAX_RESTARTS} restarts.${tail ? `\n${tail}` : ''}`, 'error', [
      { label: 'Start Again', run: () => paths.forEach((p) => void attach(p)) },
    ]);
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

/** Whether the open files still have the text a request was made for. */
function sinceNow(): (path: string) => boolean {
  const then = new Map([...docs].map(([path, rec]) => [path, rec.latest.doc]));
  return (path) => then.get(path) === docs.get(path)?.latest.doc;
}

/** F2: the name at the cursor, everywhere in the project. */
export async function renameSymbol(view: EditorView): Promise<void> {
  const path = pathOfView(view);
  const client = path ? sessionFor(path)?.client : undefined;
  const provider = client?.capabilities.renameProvider;
  if (!path || !client || !provider) {
    notify('Renaming needs a language server for this file.');
    return;
  }
  const doc = view.state.doc;
  const at = { textDocument: { uri: pathToUri(path) }, position: offsetToPosition(doc, view.state.selection.main.head) };
  const word = view.state.wordAt(view.state.selection.main.head);
  let old = word ? view.state.sliceDoc(word.from, word.to) : '';
  try {
    if (typeof provider === 'object' && provider.prepareProvider) {
      const ready = await client.request<Range | { range: Range; placeholder: string } | { defaultBehavior: boolean } | null>('textDocument/prepareRename', at);
      if (!ready) old = '';
      else if ('placeholder' in ready) old = ready.placeholder;
      else if ('start' in ready) old = view.state.sliceDoc(positionToOffset(doc, ready.start), positionToOffset(doc, ready.end));
    }
  } catch {
    old = ''; // servers answer with an error as well when there is nothing to rename
  }
  if (!old) {
    notify('There is no name to change here.');
    return;
  }
  const name = await askText({ title: `Rename ${old}`, message: 'Changes it everywhere in the project.', initial: old });
  view.focus();
  if (!name || name === old) return;
  if (view.state.doc !== doc) {
    notify('The file changed meanwhile. Try again.');
    return;
  }
  try {
    const current = sinceNow();
    const edit = await client.request<WorkspaceEdit | null>('textDocument/rename', { ...at, newName: name }, { timeoutMs: 60_000 });
    const done = edit ? await applyWorkspaceEdit(edit, { current }) : [];
    if (done.length === 0) notify('Nothing to rename.');
    else reportEdit(done, `Renamed ${old} to ${name}`);
  } catch (e) {
    notifyError(`Could not rename ${old}`, e);
  }
}

const MAX_FIXES = 25;
const isCommand = (a: CodeAction | Command): a is Command => typeof a.command === 'string';

/** ⌘. : what the language server can do about the problem or the code at the cursor. */
export async function quickFix(view: EditorView, pos?: number): Promise<void> {
  const path = pathOfView(view);
  const session = path ? sessionFor(path) : undefined;
  const client = session?.client;
  if (!path || !session || !client?.capabilities.codeActionProvider) {
    notify('Quick fixes need a language server for this file.');
    return;
  }
  const doc = view.state.doc;
  const main = view.state.selection.main;
  const from = pos ?? main.from;
  const to = pos ?? main.to;
  const line = [doc.lineAt(from).number - 1, doc.lineAt(to).number - 1] as const;
  const here = (session.raw.get(path) ?? []).filter((d) => {
    const a = positionToOffset(doc, d.range.start);
    const b = positionToOffset(doc, d.range.end);
    return pos === undefined ? d.range.start.line <= line[1] && d.range.end.line >= line[0] : a <= from && b >= from;
  });
  // At the problem itself when the cursor is only somewhere on its line.
  const nearest = here.find((d) => positionToOffset(doc, d.range.start) <= from && positionToOffset(doc, d.range.end) >= from) ?? here[0];
  const range = from === to && nearest ? nearest.range : { start: offsetToPosition(doc, from), end: offsetToPosition(doc, to) };
  let list: Array<CodeAction | Command>;
  const current = sinceNow();
  try {
    list =
      (await client.request<Array<CodeAction | Command> | null>('textDocument/codeAction', {
        textDocument: { uri: pathToUri(path) },
        range,
        context: { diagnostics: here, triggerKind: 1 },
      })) ?? [];
  } catch (e) {
    notifyError('Could not ask for fixes', e);
    return;
  }
  const rank = (a: CodeAction | Command): number => (isCommand(a) ? 2 : a.isPreferred ? 0 : a.kind?.startsWith('quickfix') ? 1 : 3);
  const usable = list
    .filter((a) => isCommand(a) || !a.disabled)
    .map((a) => [rank(a), a] as const)
    .sort((a, b) => a[0] - b[0])
    .slice(0, MAX_FIXES);
  if (usable.length === 0) {
    notify('No quick fix here.');
    return;
  }
  const items: MenuItem[] = [];
  usable.forEach(([r, action], i) => {
    if (r === 3 && i > 0 && usable[i - 1]?.[0] !== 3) items.push('separator');
    items.push({
      label: action.title,
      run: () => {
        view.focus();
        void runAction(session, action, current);
      },
    });
  });
  const at = view.coordsAtPos(from) ?? view.dom.getBoundingClientRect();
  openContextMenu(at.left, at.bottom + 4, items);
}

async function runAction(session: Session, picked: CodeAction | Command, current: (path: string) => boolean): Promise<void> {
  const client = session.client;
  if (!client) return;
  const apply = async (edit: WorkspaceEdit): Promise<void> => reportEdit(await applyWorkspaceEdit(edit, { current }), picked.title);
  try {
    let action = picked;
    if (!isCommand(action)) {
      const provider = client.capabilities.codeActionProvider;
      if (!action.edit && typeof provider === 'object' && provider.resolveProvider) action = await client.request<CodeAction>('codeAction/resolve', action);
      if ((action as CodeAction).edit) await apply((action as CodeAction).edit!);
    }
    const command = isCommand(action) ? action : (action as CodeAction).command;
    if (!command) return;
    // The edit comes back as a request of the server's: for its version of the text.
    session.onEdit = async (edit) => {
      const same = (path: string, version: number | null): boolean => version === null || version === client.version(path);
      reportEdit(await applyWorkspaceEdit(edit, { current: same }), picked.title);
    };
    try {
      await client.request('workspace/executeCommand', { command: command.command, arguments: command.arguments ?? [] }, { timeoutMs: 30_000 });
    } finally {
      session.onEdit = null;
    }
  } catch (e) {
    notifyError(`${picked.title} failed`, e);
  }
}

const ACTIONS = { goToDefinition, findReferences, renameSymbol, quickFix };

/** From the command palette. */
export async function onActiveView(what: keyof typeof ACTIONS): Promise<void> {
  const view = views.get(useEditorStore.getState().focused);
  if (!view) return;
  if (!pathOfView(view)) notify('This needs a language server for this file.');
  else await ACTIONS[what](view);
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
  if (!path) return;
  try {
    if ((await formatDoc(path, view)) === 'none') notify(`No formatter for ${docs.get(path)?.config.languageId}: install a language server for it.`);
  } catch (e) {
    notifyError('Format failed', e);
  }
}

/** Longer than this and the file is saved as it is: saving never waits for a formatter. */
const SAVE_FORMAT_MS = 3_000;

/** Format on Save. Quiet: no formatter, or code it cannot read, is no reason not to save. */
export async function formatBeforeSave(path: string): Promise<void> {
  const pane = [...views].find(([p]) => shown.get(p) === path);
  if (!pane) return; // behind another tab: saved as it is
  let late: ReturnType<typeof setTimeout> | undefined;
  const wait = new Promise<void>((done) => (late = setTimeout(done, SAVE_FORMAT_MS)));
  const stop = { now: false };
  await Promise.race([formatDoc(path, pane[1], stop).then(() => undefined, () => undefined), wait]);
  stop.now = true;
  clearTimeout(late);
}

/** 'none': nothing can format this language. Nothing is changed once `stop.now` is set. */
async function formatDoc(path: string, view: EditorView, stop?: { readonly now: boolean }): Promise<'done' | 'none'> {
  const rec = docs.get(path);
  if (!rec || rec.config.readonly) return 'done';
  const before = view.state.doc;
  // Edited meanwhile, or another file is shown: don't clobber.
  const moved = (): boolean => view.state.doc !== before || stop?.now === true;
  if (PRETTIER_LANGUAGES.has(rec.config.languageId)) {
    const formatted = await lspService.prettier(path, before.toString());
    if (formatted !== null) {
      if (!moved()) applyMinimalReplace(view, formatted);
      return 'done';
    }
  }
  const session = sessionFor(path);
  const unit = rec.config.indent.unit;
  const tabSize = unit === '\t' ? rec.config.indent.tabSize : unit.length;
  if (!session?.client?.capabilities.documentFormattingProvider) {
    // Neither the project's Prettier nor a language server: the Prettier bundled with DevLite.
    const { formatBundled } = await import('../format/bundledPrettier');
    const formatted = await formatBundled(before.toString(), rec.config.languageId, path, { tabWidth: tabSize, useTabs: unit === '\t' });
    if (formatted === null) return 'none';
    if (!moved()) applyMinimalReplace(view, formatted);
    return 'done';
  }
  const edits = await session.client.request<TextEdit[] | null>('textDocument/formatting', {
    textDocument: { uri: pathToUri(path) },
    options: { tabSize, insertSpaces: unit !== '\t' },
  });
  if (!moved() && edits?.length) view.dispatch({ changes: textEditsToChanges(before, edits), userEvent: 'format' });
  return 'done';
}

interface ServerSymbol {
  name: string;
  kind: number;
  selectionRange?: { start: { line: number; character: number } };
  /** Older servers: a flat list. */
  location?: { range: { start: { line: number; character: number } } };
  children?: ServerSymbol[];
}

/** LSP SymbolKind, the ones worth jumping to. Fields, keys and local variables are left out. */
const SYMBOL_KINDS: Readonly<Record<number, string>> = {
  2: 'module', 3: 'namespace', 5: 'class', 6: 'method', 9: 'constructor', 10: 'enum', 11: 'interface', 12: 'function', 14: 'constant', 23: 'struct', 26: 'type',
};

/** The file's symbols from its language server; null when none runs or it does not list them. */
export async function serverSymbols(path: string): Promise<FileSymbol[] | null> {
  const client = sessionFor(path)?.client;
  if (!client?.capabilities.documentSymbolProvider || !client.isOpen(path)) return null;
  const list = await client.request<ServerSymbol[] | null>('textDocument/documentSymbol', { textDocument: { uri: pathToUri(path) } }, { timeoutMs: 2_000 });
  const out: FileSymbol[] = [];
  const walk = (items: readonly ServerSymbol[], depth: number): void => {
    for (const s of items) {
      const kind = SYMBOL_KINDS[s.kind] ?? (s.kind === 13 && depth === 0 ? 'variable' : undefined);
      const at = s.selectionRange?.start ?? s.location?.range.start;
      if (kind && at) out.push({ name: s.name, kind, line: at.line + 1, column: at.character, depth });
      if (s.children) walk(s.children, kind ? depth + 1 : depth);
    }
  };
  walk(list ?? [], 0);
  return out;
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
