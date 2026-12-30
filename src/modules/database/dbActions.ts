/**
 * Database panel actions. Every connection and query starts from a user action here; the
 * backend never connects on its own.
 */
import { databaseService } from '../../services/database';
import { toIpcError } from '../../services/ipc';
import { askChoice } from '../../stores/dialog';
import { notify } from '../../stores/notify';
import { setBottomView } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import type { DbConnectionConfig, DbKind, DbPasswordChange, DbResultSet, SavedDbConnection } from '../../types/ipc';
import { useEditorStore } from '../editor/editorStore';
import { shown, views } from '../editor/registry';
import { detectLanguageId } from '../languages/detect';
import { toolsService } from '../../services/tools';
import { baseName } from '../../utils/path';
import { forget, remember } from './dbHistory';
import { changesTables, columnsQuery, readColumns, readTables, rowsQuery, tableRef, tablesQuery, toCsv, type DbTable } from './schema';
import { emptyConfig, queryLanguage, useDbStore, type ConnectionDraft } from './dbStore';

const set = useDbStore.setState;
const get = useDbStore.getState;

function without<T>(rec: Record<number, T>, id: number): Record<number, T> {
  const next = { ...rec };
  delete next[id];
  return next;
}

function setError(id: number, message: string | null): void {
  set((s) => ({ errors: message === null ? without(s.errors, id) : { ...s.errors, [id]: message } }));
}

export async function loadConnections(): Promise<void> {
  try {
    const [listing, tools] = await Promise.all([databaseService.list(), databaseService.tools()]);
    set((s) => ({
      loaded: true,
      connections: listing.connections,
      connected: listing.connected,
      mongosh: tools.mongosh,
      activeId:
        s.activeId !== null && listing.connections.some((c) => c.id === s.activeId)
          ? s.activeId
          : (listing.connections[0]?.id ?? null),
    }));
  } catch (e) {
    set({ loaded: true });
    notify(`Could not load database connections: ${toIpcError(e).message}`, 'error');
  }
}

export function showDatabasePanel(): void {
  setBottomView('database');
  const layout = useLayoutStore.getState();
  if (!layout.visible.bottom) layout.toggle('bottom');
}

export function setActive(id: number): void {
  set({ activeId: id });
}

export function setQuery(id: number, text: string): void {
  set((s) => ({ queries: { ...s.queries, [id]: text } }));
}

/** Puts an earlier query in the box. What was typed there goes to the history, not away. */
export function putQuery(id: number, text: string): void {
  const typed = get().queries[id] ?? '';
  if (typed.trim() && typed.trim() !== text) void remember(id, typed);
  set((s) => ({ queries: { ...s.queries, [id]: text }, queryVersion: s.queryVersion + 1 }));
}

export function setMaxRows(n: number): void {
  set({ maxRows: n });
}

export function setResultTab(id: number, index: number): void {
  set((s) => ({ resultTab: { ...s.resultTab, [id]: index } }));
}

// ---- Connection form ----------------------------------------------------------------------

export function newConnection(kind: DbKind = 'postgres'): void {
  set({ draft: { id: null, config: emptyConfig(kind), password: '', clearPassword: false, busy: null, result: null } });
}

export function editConnection(c: SavedDbConnection): void {
  const { id, ...config } = c;
  set({ draft: { id, config, password: '', clearPassword: false, busy: null, result: null } });
}

export function closeDraft(): void {
  set({ draft: null });
}

export function updateDraft(patch: Partial<DbConnectionConfig>, extra: Partial<Pick<ConnectionDraft, 'password' | 'clearPassword'>> = {}): void {
  const d = get().draft;
  if (!d) return;
  let config = { ...d.config, ...patch };
  if (patch.kind && patch.kind !== d.config.kind) {
    // Switching kind resets the fields that do not apply.
    const fresh = emptyConfig(patch.kind);
    config = { ...fresh, name: d.config.name, user: patch.kind === 'sqlite' ? '' : d.config.user, database: patch.kind === 'sqlite' ? '' : d.config.database };
  }
  set({ draft: { ...d, ...extra, config, result: null } });
}

export function passwordChange(d: ConnectionDraft): DbPasswordChange {
  if (d.config.kind === 'sqlite') return d.id === null ? { kind: 'keep' } : { kind: 'clear' };
  if (d.password !== '') return { kind: 'set', value: d.password };
  if (d.clearPassword) return { kind: 'clear' };
  return { kind: 'keep' };
}

export async function pickSqliteFile(): Promise<void> {
  try {
    const path = await databaseService.pickSqliteFile();
    if (path) {
      const name = get().draft?.config.name;
      updateDraft({ path, ...(name ? {} : { name: path.split('/').pop() ?? path }) });
    }
  } catch (e) {
    notify(`Could not choose the file: ${toIpcError(e).message}`, 'error');
  }
}

export async function testDraft(): Promise<void> {
  const d = get().draft;
  if (!d || d.busy) return;
  set({ draft: { ...d, busy: 'test', result: null } });
  try {
    const info = await databaseService.test(d.id, d.config, passwordChange(d));
    set((s) => (s.draft ? { draft: { ...s.draft, busy: null, result: { ok: true, text: `Connected in ${info.elapsedMs} ms · ${info.serverVersion}` } } } : {}));
  } catch (e) {
    set((s) => (s.draft ? { draft: { ...s.draft, busy: null, result: { ok: false, text: toIpcError(e).message } } } : {}));
  }
}

export async function saveDraft(): Promise<void> {
  const d = get().draft;
  if (!d || d.busy) return;
  set({ draft: { ...d, busy: 'save', result: null } });
  try {
    const saved = await databaseService.save(d.id, d.config, passwordChange(d));
    set((s) => {
      const exists = s.connections.some((c) => c.id === saved.id);
      return {
        draft: null,
        connections: exists ? s.connections.map((c) => (c.id === saved.id ? saved : c)) : [...s.connections, saved],
        // Saving an existing connection closes it (the next query reconnects with the new settings).
        tables: without(s.tables, saved.id),
        columns: without(s.columns, saved.id),
        tablesError: without(s.tablesError, saved.id),
        connected: s.connected.filter((x) => x !== saved.id),
        activeId: d.id === null ? saved.id : s.activeId,
      };
    });
  } catch (e) {
    set((s) => (s.draft ? { draft: { ...s.draft, busy: null, result: { ok: false, text: toIpcError(e).message } } } : {}));
  }
}

export async function deleteConnection(c: SavedDbConnection): Promise<void> {
  const choice = await askChoice({
    title: `Delete the connection “${c.name}”?`,
    message: c.hasPassword
      ? 'Its saved password is removed from the keychain. The database itself is not touched.'
      : 'The database itself is not touched.',
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'delete', label: 'Delete', danger: true, primary: true },
    ],
  });
  if (choice !== 'delete') return;
  try {
    await databaseService.remove(c.id);
    void forget(c.id);
    set((s) => ({
      connections: s.connections.filter((x) => x.id !== c.id),
      connected: s.connected.filter((x) => x !== c.id),
      activeId: s.activeId === c.id ? (s.connections.find((x) => x.id !== c.id)?.id ?? null) : s.activeId,
      output: without(s.output, c.id),
      queries: without(s.queries, c.id),
      errors: without(s.errors, c.id),
      tables: without(s.tables, c.id),
      columns: without(s.columns, c.id),
      tablesError: without(s.tablesError, c.id),
    }));
  } catch (e) {
    notify(`Could not delete the connection: ${toIpcError(e).message}`, 'error');
  }
}

// ---- Connect and run ------------------------------------------------------------------------

export async function connect(id: number): Promise<boolean> {
  if (get().connected.includes(id)) return true;
  if (get().running[id]) return false;
  set((s) => ({ running: { ...s.running, [id]: 'connect' } }));
  setError(id, null);
  try {
    await databaseService.connect(id);
    set((s) => ({ connected: s.connected.includes(id) ? s.connected : [...s.connected, id] }));
    return true;
  } catch (e) {
    setError(id, toIpcError(e).message);
    return false;
  } finally {
    set((s) => ({ running: without(s.running, id) }));
  }
}

export async function disconnect(id: number): Promise<void> {
  try {
    await databaseService.disconnect(id);
  } finally {
    set((s) => ({ connected: s.connected.filter((x) => x !== id) }));
  }
}

// ---- What is in the database ------------------------------------------------------------------

const SCHEMA_ROWS = 10_000;
const SCHEMA_SECS = 20;

/** Asks the database about itself, beside the user's own queries. */
async function look(id: number, script: string): Promise<DbResultSet | undefined> {
  set((s) => ({ running: { ...s.running, [id]: 'tables' } }));
  try {
    const out = await databaseService.query(id, script, SCHEMA_ROWS, SCHEMA_SECS);
    if (out.disconnected) set((s) => ({ connected: s.connected.filter((x) => x !== id) }));
    if (out.error) throw new Error(out.error);
    return out.results[0];
  } finally {
    set((s) => ({ running: without(s.running, id) }));
  }
}

export async function loadTables(id: number): Promise<void> {
  const c = get().connections.find((x) => x.id === id);
  if (!c || get().running[id]) return;
  try {
    const tables = readTables(await look(id, tablesQuery(c)));
    set((s) => ({ tables: { ...s.tables, [id]: tables }, columns: without(s.columns, id), tablesError: without(s.tablesError, id) }));
  } catch (e) {
    set((s) => ({ tablesError: { ...s.tablesError, [id]: toIpcError(e).message } }));
  }
}

export async function loadColumns(id: number, t: DbTable): Promise<void> {
  const c = get().connections.find((x) => x.id === id);
  if (!c || get().running[id]) return;
  try {
    const columns = readColumns(await look(id, columnsQuery(t, c.kind)));
    set((s) => ({ columns: { ...s.columns, [id]: { ...s.columns[id], [tableRef(t, c.kind)]: columns } } }));
  } catch (e) {
    notify(`Could not read the columns: ${toIpcError(e).message}`, 'error');
  }
}

/** The first rows of a table. The query box keeps what is typed in it; an empty one shows the query. */
export async function showRows(id: number, t: DbTable): Promise<void> {
  const c = get().connections.find((x) => x.id === id);
  if (!c) return;
  const script = rowsQuery(t, c.kind);
  if (!(get().queries[id] ?? '').trim()) putQuery(id, script);
  await runQuery(id, script);
}

export async function saveCsv(name: string, r: DbResultSet): Promise<void> {
  const day = new Date().toLocaleDateString('sv');
  try {
    const path = await toolsService.saveTextAs(`${name} ${day}.csv`, toCsv(r));
    if (path) notify(`Saved ${r.rows.length.toLocaleString()} rows in ${baseName(path)}${r.truncated ? '. There are more: raise “Rows” to get them too.' : ''}`);
  } catch (e) {
    notify(`Could not save the file: ${toIpcError(e).message}`, 'error');
  }
}

/** Runs `script` (default: the query box) on connection `id` (default: the active one). */
export async function runQuery(id: number | null = get().activeId, script?: string): Promise<void> {
  if (id === null) {
    notify('Choose a database connection first', 'info');
    return;
  }
  const text = script ?? get().queries[id] ?? '';
  if (!text.trim()) {
    setError(id, 'Nothing to run');
    return;
  }
  if (get().running[id]) return;
  if (!(await connect(id))) return;
  set((s) => ({ running: { ...s.running, [id]: 'query' }, resultTab: { ...s.resultTab, [id]: 0 } }));
  setError(id, null);
  void remember(id, text);
  try {
    const out = await databaseService.query(id, text, get().maxRows, null);
    set((s) => ({ output: { ...s.output, [id]: out } }));
    // Read again by the list, if it shows.
    if (changesTables(text)) set((s) => ({ tables: without(s.tables, id), tablesError: without(s.tablesError, id) }));
    // The backend closes a connection that broke or did not stop after a cancel.
    if (out.disconnected) set((s) => ({ connected: s.connected.filter((x) => x !== id) }));
  } catch (e) {
    const err = toIpcError(e);
    setError(id, err.message);
    if (err.message === 'Not connected') set((s) => ({ connected: s.connected.filter((x) => x !== id) }));
  } finally {
    set((s) => ({ running: without(s.running, id) }));
  }
}

export async function cancelQuery(id: number): Promise<void> {
  try {
    await databaseService.cancel(id);
  } catch (e) {
    notify(`Could not cancel: ${toIpcError(e).message}`, 'error');
  }
}

/** Language ids each kind of connection accepts from an editor file. */
function fits(kind: DbKind, languageId: string): boolean {
  if (kind === 'mongo') return languageId === 'mongodb' || languageId === 'javascript';
  return ['sql', 'postgresql', 'mysql', 'sqlite'].includes(languageId);
}

/** Runs the editor's selection (or whole file) on the active connection. */
export async function runEditorSelection(): Promise<void> {
  const pane = useEditorStore.getState().focused;
  const view = views.get(pane);
  const path = shown.get(pane);
  if (!view || !path) {
    notify('Open a .sql or .mongodb file to run it', 'info');
    return;
  }
  const { activeId, connections, loaded } = get();
  if (!loaded) await loadConnections();
  const conn = connections.find((c) => c.id === (activeId ?? get().activeId));
  showDatabasePanel();
  if (!conn) {
    notify('Choose a database connection in the Database panel first', 'info');
    return;
  }
  const lang = detectLanguageId(path);
  if (!fits(conn.kind, lang)) {
    notify(`“${conn.name}” runs ${queryLanguage(conn.kind) === 'mongodb' ? 'MongoDB scripts' : 'SQL'}; this file is not one`, 'info');
    return;
  }
  const sel = view.state.selection.main;
  const text = sel.empty ? view.state.doc.toString() : view.state.sliceDoc(sel.from, sel.to);
  await runQuery(conn.id, text);
}
