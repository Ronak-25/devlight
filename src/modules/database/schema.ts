import type { DbConnectionConfig, DbKind, DbResultSet } from '../../types/ipc';

export interface DbTable {
  schema: string;
  name: string;
  view: boolean;
}

export interface DbColumn {
  name: string;
  type: string;
}

const text = (s: string, kind: DbKind): string => `'${(kind === 'mysql' ? s.replace(/\\/g, '\\\\') : s).replace(/'/g, "''")}'`;
const name = (s: string, kind: DbKind): string => (kind === 'mysql' ? `\`${s.replace(/`/g, '``')}\`` : `"${s.replace(/"/g, '""')}"`);

/** The table as a query names it. */
export function tableRef(t: DbTable, kind: DbKind): string {
  if (kind === 'mongo') return `db.getCollection(${JSON.stringify(t.name)})`;
  return t.schema ? `${name(t.schema, kind)}.${name(t.name, kind)}` : name(t.name, kind);
}

/** Lists what is in the database: schema, name and kind of each table and view. */
export function tablesQuery(c: Pick<DbConnectionConfig, 'kind' | 'database'>): string {
  switch (c.kind) {
    case 'postgres':
      return `SELECT n.nspname, c.relname, c.relkind::text FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT c.relispartition AND left(n.nspname, 3) <> 'pg_' AND n.nspname <> 'information_schema' ORDER BY 1, 2`;
    case 'mysql':
      return `SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE ${
        c.database ? 'table_schema = DATABASE()' : "table_schema NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys')"
      } ORDER BY 1, 2`;
    case 'sqlite':
      return "SELECT '' AS s, name, type FROM sqlite_master WHERE type IN ('table', 'view') AND substr(name, 1, 7) <> 'sqlite_' ORDER BY name";
    case 'mongo':
      return "db.getCollectionInfos().map((c) => ({ s: '', name: c.name, type: c.type })).filter((c) => !c.name.startsWith('system.')).sort((a, b) => (a.name < b.name ? -1 : 1))";
  }
}

export function columnsQuery(t: DbTable, kind: DbKind): string {
  switch (kind) {
    case 'postgres':
      return `SELECT a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod) FROM pg_catalog.pg_attribute a
WHERE a.attrelid = ${text(tableRef(t, kind), kind)}::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`;
    case 'mysql':
      return `SELECT column_name, column_type FROM information_schema.columns WHERE table_schema = ${text(t.schema, kind)} AND table_name = ${text(t.name, kind)} ORDER BY ordinal_position`;
    case 'sqlite':
      return `SELECT name, type FROM pragma_table_info(${text(t.name, kind)})`;
    case 'mongo':
      // From one document: collections have no fixed fields.
      return `Object.entries(${tableRef(t, kind)}.findOne() ?? {}).map(([k, v]) => ({ name: k, type: v === null ? 'null' : Array.isArray(v) ? 'array' : (v._bsontype ?? v.constructor?.name ?? typeof v) }))`;
  }
}

export const ROWS_SHOWN = 100;

export function rowsQuery(t: DbTable, kind: DbKind): string {
  return kind === 'mongo' ? `${tableRef(t, kind)}.find().limit(${ROWS_SHOWN})` : `SELECT * FROM ${tableRef(t, kind)} LIMIT ${ROWS_SHOWN};`;
}

export const readTables = (r: DbResultSet | undefined): DbTable[] =>
  (r?.rows ?? []).map(([schema, n, type]) => ({ schema: schema ?? '', name: n ?? '', view: /^[vm]$|view/i.test(type ?? '') }));

export const readColumns = (r: DbResultSet | undefined): DbColumn[] => (r?.rows ?? []).map(([n, type]) => ({ name: n ?? '', type: type ?? '' }));

/** The statement may have added, removed or renamed a table. */
export const changesTables = (script: string): boolean => /\b(create|drop|alter|rename|createCollection|renameCollection)\b/i.test(script);

/** For spreadsheets: Excel reads UTF-8 only with the mark in front. NULL is an empty cell. */
export function toCsv(r: DbResultSet): string {
  const cell = (v: string | null): string => (v === null ? '' : /[",\r\n]|^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return `\uFEFF${[r.columns, ...r.rows].map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}
