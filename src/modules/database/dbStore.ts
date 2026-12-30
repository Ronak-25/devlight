import { create } from 'zustand';
import type { DbConnectionConfig, DbKind, DbQueryOutput, SavedDbConnection } from '../../types/ipc';
import type { DbColumn, DbTable } from './schema';

/** The connection form (new or edit). The password is only held while the form is open. */
export interface ConnectionDraft {
  id: number | null;
  config: DbConnectionConfig;
  /** New password typed in the form; '' with `clearPassword` false keeps the stored one. */
  password: string;
  clearPassword: boolean;
  busy: 'test' | 'save' | null;
  result: { ok: boolean; text: string } | null;
}

export interface DbState {
  loaded: boolean;
  connections: SavedDbConnection[];
  connected: number[];
  /** Connection the query box runs against. */
  activeId: number | null;
  /** Query text per connection (kept for this run of the app). */
  queries: Record<number, string>;
  /** Connections with a query or connect in flight. */
  running: Record<number, 'connect' | 'query' | 'tables'>;
  /** What is in each connected database; columns by the table's name in a query. */
  tables: Record<number, DbTable[]>;
  columns: Record<number, Record<string, DbColumn[]>>;
  tablesError: Record<number, string>;
  showTables: boolean;
  /** Grows when the query box gets other text than what is typed in it. */
  queryVersion: number;
  output: Record<number, DbQueryOutput>;
  /** Selected result tab per connection. */
  resultTab: Record<number, number>;
  errors: Record<number, string>;
  maxRows: number;
  draft: ConnectionDraft | null;
  mongosh: string | null | undefined;
}

export const ROW_LIMITS = [100, 1000, 5000, 10000] as const;

export const useDbStore = create<DbState>()(() => ({
  loaded: false,
  connections: [],
  connected: [],
  activeId: null,
  queries: {},
  running: {},
  tables: {},
  columns: {},
  tablesError: {},
  showTables: true,
  queryVersion: 0,
  output: {},
  resultTab: {},
  errors: {},
  maxRows: 1000,
  draft: null,
  mongosh: undefined,
}));

export const KIND_LABEL: Record<DbKind, string> = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  sqlite: 'SQLite',
  mongo: 'MongoDB',
};

export const DEFAULT_PORT: Record<DbKind, number | null> = {
  postgres: 5432,
  mysql: 3306,
  sqlite: null,
  mongo: 27017,
};

/** Language of the query box. */
export function queryLanguage(kind: DbKind): string {
  return kind === 'postgres' ? 'postgresql' : kind === 'mysql' ? 'mysql' : kind === 'sqlite' ? 'sqlite' : 'mongodb';
}

export function emptyConfig(kind: DbKind = 'postgres'): DbConnectionConfig {
  return {
    name: '',
    kind,
    host: kind === 'sqlite' ? '' : 'localhost',
    port: null,
    user: '',
    database: '',
    path: '',
    options: '',
    tls: kind === 'postgres' ? 'prefer' : 'disable',
    readOnly: false,
    hasPassword: false,
  };
}

/** One-line summary of a connection for lists. */
export function describe(c: DbConnectionConfig): string {
  if (c.kind === 'sqlite') return c.path.split('/').pop() ?? c.path;
  const port = c.port ?? DEFAULT_PORT[c.kind];
  const who = c.user ? `${c.user}@` : '';
  const db = c.database ? `/${c.database}` : '';
  return `${who}${c.host}${port ? `:${port}` : ''}${db}`;
}

/** Status line for a finished query. */
export function summarize(o: DbQueryOutput): string {
  const sets = o.results.length;
  const time = o.elapsedMs < 1000 ? `${o.elapsedMs} ms` : `${(o.elapsedMs / 1000).toFixed(1)} s`;
  const state = o.cancelled ? 'Cancelled' : o.timedOut ? 'Timed out' : o.error ? 'Failed' : 'Done';
  return `${state} · ${sets} result${sets === 1 ? '' : 's'} · ${time}`;
}

/** Text for one result's footer, e.g. "1,000 of 52,000 rows". */
export function rowsLabel(r: { rows: unknown[]; totalRows: number; truncated: boolean; affected: number | null; columns: string[]; message: string | null }): string {
  if (r.message !== null) return '';
  if (r.columns.length === 0 && r.affected !== null) return `${r.affected.toLocaleString()} row${r.affected === 1 ? '' : 's'} affected`;
  const shown = r.rows.length.toLocaleString();
  if (!r.truncated) return `${shown} row${r.rows.length === 1 ? '' : 's'}`;
  return r.totalRows > r.rows.length ? `${shown} of ${r.totalRows.toLocaleString()} rows (limit)` : `first ${shown} rows (more not fetched)`;
}
