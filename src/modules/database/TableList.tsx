import { useEffect, useState } from 'react';
import type { SavedDbConnection } from '../../types/ipc';
import { connect, loadColumns, loadTables, showRows } from './dbActions';
import { useDbStore } from './dbStore';
import { tableRef, type DbTable } from './schema';

const MAX_SHOWN = 500;

/** The tables of the active connection. A click shows the first rows, the arrow the columns. */
export function TableList({ c, connected, busy }: { c: SavedDbConnection; connected: boolean; busy: boolean }) {
  const found = useDbStore((s) => s.tables[c.id]);
  const columns = useDbStore((s) => s.columns[c.id]);
  const error = useDbStore((s) => s.tablesError[c.id]);
  const [find, setFind] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (connected && !busy && !found && !error) void loadTables(c.id);
  }, [c.id, connected, busy, found, error]);

  const words = find.trim().toLowerCase();
  const list = (found ?? []).filter((t) => `${t.schema}.${t.name}`.toLowerCase().includes(words));
  // One schema is not worth saying on every line.
  const schemas = new Set((found ?? []).map((t) => t.schema)).size > 1;
  const toggle = (t: DbTable, ref: string): void => {
    setOpen((o) => ({ ...o, [ref]: !o[ref] }));
    if (!open[ref] && !columns?.[ref]) void loadColumns(c.id, t);
  };
  return (
    <aside className="db__tables" aria-label="Tables">
      <header className="db__list-head">
        <span>{c.kind === 'mongo' ? 'Collections' : 'Tables'}</span>
        <button type="button" className="icon-btn" title="Read the list again" aria-label="Refresh tables" disabled={!connected || busy} onClick={() => void loadTables(c.id)}>
          ↻
        </button>
      </header>
      {!connected ? (
        <p className="muted pad">
          <button type="button" className="link" disabled={busy} onClick={() => void connect(c.id)}>
            Connect
          </button>{' '}
          to see them.
        </p>
      ) : error ? (
        <p className="error-text pad">{error}</p>
      ) : !found ? (
        <p className="muted pad">Reading…</p>
      ) : (
        <>
          {found.length > 8 ? (
            <input className="input db__find" type="search" placeholder="Find a table" aria-label="Find a table" spellCheck={false} value={find} onChange={(e) => setFind(e.target.value)} />
          ) : null}
          <div className="db__conns">
            {list.length === 0 ? <p className="muted pad">{found.length === 0 ? 'Nothing in this database yet.' : 'No table with this name.'}</p> : null}
            {list.slice(0, MAX_SHOWN).map((t) => {
              const ref = tableRef(t, c.kind);
              return (
                <div key={ref}>
                  <div className="db__table">
                    <button type="button" className={`db__arrow ${open[ref] ? 'is-open' : ''}`} aria-label={`Columns of ${t.name}`} aria-expanded={open[ref] === true} disabled={busy && !open[ref]} onClick={() => toggle(t, ref)}>
                      ›
                    </button>
                    <button type="button" className="db__table-name" title={`Show the first rows of ${ref}`} disabled={busy} onClick={() => void showRows(c.id, t)}>
                      {schemas && t.schema ? <span className="muted">{t.schema}.</span> : null}
                      {t.name}
                      {t.view ? <span className="db__badge">view</span> : null}
                    </button>
                  </div>
                  {open[ref] ? (
                    <ul className="db__columns">
                      {columns?.[ref]?.map((col) => (
                        <li key={col.name} title={`${col.name} ${col.type}`}>
                          {col.name} <span className="muted">{col.type}</span>
                        </li>
                      )) ?? <li className="muted">Reading…</li>}
                    </ul>
                  ) : null}
                </div>
              );
            })}
            {list.length > MAX_SHOWN ? <p className="muted pad">{list.length - MAX_SHOWN} more: type a part of the name.</p> : null}
          </div>
        </>
      )}
    </aside>
  );
}
