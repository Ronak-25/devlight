import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbConnectionConfig, DbPasswordChange, DbQueryOutput, SavedDbConnection } from '../../types/ipc';

const calls: string[] = [];
let connectFails = false;
let queryResult: DbQueryOutput;
let dialogAnswer: string | null = 'delete';

const pg: SavedDbConnection = {
  id: 1,
  name: 'Local PG',
  kind: 'postgres',
  host: 'localhost',
  port: null,
  user: 'me',
  database: 'app',
  path: '',
  options: '',
  tls: 'prefer',
  readOnly: false,
  hasPassword: true,
};

vi.mock('../../services/database', () => ({
  databaseService: {
    list: vi.fn(async () => ({ connections: [pg], connected: [] })),
    tools: vi.fn(async () => ({ mongosh: null })),
    save: vi.fn(async (id: number | null, config: DbConnectionConfig, password: DbPasswordChange) => {
      calls.push(`save ${id} ${config.name} ${JSON.stringify(password)}`);
      return { ...config, id: id ?? 7, hasPassword: password.kind === 'set' || (password.kind === 'keep' && config.hasPassword) };
    }),
    remove: vi.fn(async (id: number) => {
      calls.push(`remove ${id}`);
      return null;
    }),
    test: vi.fn(async () => ({ serverVersion: 'PostgreSQL 16.4', elapsedMs: 12 })),
    connect: vi.fn(async (id: number) => {
      calls.push(`connect ${id}`);
      if (connectFails) throw { kind: 'Db', message: 'password authentication failed for user "me"' };
      return { serverVersion: 'PostgreSQL 16.4', elapsedMs: 5 };
    }),
    disconnect: vi.fn(async (id: number) => {
      calls.push(`disconnect ${id}`);
      return null;
    }),
    query: vi.fn(async (id: number, script: string, maxRows: number) => {
      calls.push(`query ${id} ${script} ${maxRows}`);
      return queryResult;
    }),
    cancel: vi.fn(async () => true),
  },
}));

vi.mock('../../stores/dialog', () => ({ askChoice: vi.fn(async () => dialogAnswer) }));

import { connect, deleteConnection, editConnection, loadConnections, newConnection, passwordChange, runQuery, saveDraft, setQuery, testDraft, updateDraft } from './dbActions';
import { describe as describeConn, rowsLabel, summarize, useDbStore } from './dbStore';

const ok = (over: Partial<DbQueryOutput> = {}): DbQueryOutput => ({
  results: [{ columns: ['n'], rows: [['1']], totalRows: 1, truncated: false, affected: null, message: null }],
  error: null,
  cancelled: false,
  timedOut: false,
  disconnected: false,
  elapsedMs: 4,
  ...over,
});

beforeEach(async () => {
  calls.length = 0;
  connectFails = false;
  dialogAnswer = 'delete';
  queryResult = ok();
  useDbStore.setState({ loaded: false, connections: [], connected: [], activeId: null, queries: {}, running: {}, output: {}, errors: {}, resultTab: {}, draft: null, maxRows: 1000 });
  await loadConnections();
});

describe('helpers', () => {
  it('describes connections and results', () => {
    expect(describeConn(pg)).toBe('me@localhost:5432/app');
    expect(describeConn({ ...pg, kind: 'sqlite', path: '/x/y/app.db' })).toBe('app.db');
    const base = { columns: ['a'], rows: [[null]], affected: null, message: null };
    expect(rowsLabel({ ...base, totalRows: 1, truncated: false })).toBe('1 row');
    expect(rowsLabel({ ...base, totalRows: 52000, truncated: true })).toBe(`1 of ${(52000).toLocaleString()} rows (limit)`);
    expect(rowsLabel({ ...base, totalRows: 1, truncated: true })).toBe('first 1 rows (more not fetched)');
    expect(rowsLabel({ columns: [], rows: [], totalRows: 0, truncated: false, affected: 3, message: null })).toBe('3 rows affected');
    expect(summarize(ok({ cancelled: true, elapsedMs: 1500 }))).toBe('Cancelled · 1 result · 1.5 s');
  });
});

describe('connection form', () => {
  it('sends a new password, keeps or clears the stored one', () => {
    newConnection();
    const d = () => useDbStore.getState().draft!;
    expect(passwordChange(d())).toEqual({ kind: 'keep' });
    updateDraft({}, { password: 's3cret' });
    expect(passwordChange(d())).toEqual({ kind: 'set', value: 's3cret' });
    editConnection(pg);
    expect(passwordChange(d())).toEqual({ kind: 'keep' });
    updateDraft({}, { clearPassword: true, password: '' });
    expect(passwordChange(d())).toEqual({ kind: 'clear' });
  });

  it('resets kind-specific fields when the type changes', () => {
    editConnection(pg);
    updateDraft({ kind: 'sqlite' });
    expect(useDbStore.getState().draft!.config).toMatchObject({ kind: 'sqlite', name: 'Local PG', host: '', user: '', tls: 'disable' });
  });

  it('tests and saves; a new connection becomes the active one', async () => {
    newConnection('mysql');
    updateDraft({ name: 'My', host: 'db.local', user: 'root' }, { password: 'pw' });
    await testDraft();
    expect(useDbStore.getState().draft!.result).toEqual({ ok: true, text: 'Connected in 12 ms · PostgreSQL 16.4' });
    await saveDraft();
    expect(calls).toContain('save null My {"kind":"set","value":"pw"}');
    const s = useDbStore.getState();
    expect(s.draft).toBeNull();
    expect(s.activeId).toBe(7);
    expect(s.connections.map((c) => c.id)).toEqual([1, 7]);
  });

  it('asks before deleting', async () => {
    dialogAnswer = 'cancel';
    await deleteConnection(pg);
    expect(calls).toEqual([]);
    dialogAnswer = 'delete';
    await deleteConnection(pg);
    expect(calls).toEqual(['remove 1']);
    expect(useDbStore.getState()).toMatchObject({ connections: [], activeId: null });
  });
});

describe('running queries', () => {
  it('connects on first run, then runs the query box with the row limit', async () => {
    setQuery(1, 'SELECT 1');
    await runQuery();
    expect(calls).toEqual(['connect 1', 'query 1 SELECT 1 1000']);
    await runQuery();
    expect(calls.at(-1)).toBe('query 1 SELECT 1 1000');
    expect(calls.filter((c) => c.startsWith('connect'))).toHaveLength(1);
    expect(useDbStore.getState().output[1]).toEqual(queryResult);
  });

  it('shows the connect error and does not run', async () => {
    connectFails = true;
    expect(await connect(1)).toBe(false);
    setQuery(1, 'SELECT 1');
    await runQuery(1);
    expect(calls.some((c) => c.startsWith('query'))).toBe(false);
    expect(useDbStore.getState().errors[1]).toContain('password authentication failed');
  });

  it('refuses an empty script and forgets a connection the backend closed', async () => {
    await runQuery(1);
    expect(useDbStore.getState().errors[1]).toBe('Nothing to run');
    queryResult = ok({ disconnected: true, error: 'The connection was closed' });
    setQuery(1, 'SELECT 1');
    await runQuery(1);
    expect(useDbStore.getState().connected).toEqual([]);
  });
});
