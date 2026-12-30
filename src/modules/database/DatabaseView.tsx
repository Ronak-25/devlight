import { useEffect, useState } from 'react';
import type { SavedDbConnection } from '../../types/ipc';
import { ConnectionForm } from './ConnectionForm';
import {
  cancelQuery,
  connect,
  deleteConnection,
  disconnect,
  editConnection,
  loadConnections,
  newConnection,
  runQuery,
  saveCsv,
  setActive,
  setMaxRows,
  setQuery,
  setResultTab,
  putQuery,
} from './dbActions';
import { forget, loadHistory, useDbHistory } from './dbHistory';
import { TableList } from './TableList';
import { PickList, type PickItem } from '../palette/PickList';
import { describe, KIND_LABEL, queryLanguage, ROW_LIMITS, rowsLabel, summarize, useDbStore } from './dbStore';
import { QueryEditor } from './QueryEditor';
import { copyText, ResultGrid, toTsv } from './ResultGrid';

function ConnectionRow({ c, active, connected, running }: { c: SavedDbConnection; active: boolean; connected: boolean; running: boolean }) {
  return (
    <div
      className={`search-row db__conn${active ? ' is-active' : ''}`}
      role="option"
      aria-selected={active}
      tabIndex={0}
      onClick={() => setActive(c.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') setActive(c.id);
      }}
    >
      <span className={`db__dot${connected ? ' is-on' : ''}${running ? ' is-busy' : ''}`} title={connected ? 'Connected' : 'Not connected'} />
      <span className="db__conn-text">
        <span className="db__conn-name">
          {c.name}
          {c.readOnly ? <span className="db__badge">read-only</span> : null}
        </span>
        <span className="muted db__conn-sub" title={describe(c)}>
          {KIND_LABEL[c.kind]} · {describe(c)}
        </span>
      </span>
      <span className="scm__row-actions">
        {connected ? (
          <button type="button" className="icon-btn" title="Disconnect" onClick={(e) => (e.stopPropagation(), void disconnect(c.id))}>
            ⏏
          </button>
        ) : (
          <button type="button" className="icon-btn" title="Connect" disabled={running} onClick={(e) => (e.stopPropagation(), void connect(c.id))}>
            ⚡
          </button>
        )}
        <button type="button" className="icon-btn" title="Edit" onClick={(e) => (e.stopPropagation(), editConnection(c))}>
          ✎
        </button>
        <button type="button" className="icon-btn" title="Delete" onClick={(e) => (e.stopPropagation(), void deleteConnection(c))}>
          🗑
        </button>
      </span>
    </div>
  );
}

const HINT = {
  sql: 'SQL to run. ⌘Enter runs everything; several statements give several results.',
  mongo: 'mongosh script, e.g. db.users.find({ active: true }). ⌘Enter runs; the last value is shown.',
};

/** Queries run on this connection before; picking one puts it in the box. */
function History({ id, onClose }: { id: number; onClose: () => void }) {
  const list = useDbHistory((s) => s.list);
  useEffect(() => void loadHistory(), []);
  const when = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const items: PickItem[] = list
    .filter((q) => q.on === id)
    .map((q) => ({ key: q.text, name: q.text.replace(/\s+/g, ' ').slice(0, 300), keys: when.format(q.at) }));
  if (items.length > 0) items.push({ key: '', name: 'Clear the history of this connection' });
  return (
    <PickList
      items={items}
      label="Earlier queries"
      empty="No query has been run here yet"
      onPick={(q) => {
        if (q.key) putQuery(id, q.key);
        else void forget(id);
        onClose();
      }}
      onClose={onClose}
    />
  );
}

/** Database panel (lazy chunk): saved connections, a query box and the result grid. */
export default function DatabaseView() {
  const s = useDbStore();
  useEffect(() => {
    if (!s.loaded) void loadConnections();
  }, [s.loaded]);

  const [history, setHistory] = useState(false);
  const active = s.connections.find((c) => c.id === s.activeId) ?? null;
  const id = active?.id ?? null;
  const running = id !== null ? s.running[id] : undefined;
  const output = id !== null ? s.output[id] : undefined;
  const error = id !== null ? s.errors[id] : undefined;
  const tab = id !== null ? Math.min(s.resultTab[id] ?? 0, Math.max((output?.results.length ?? 1) - 1, 0)) : 0;
  const result = output?.results[tab];

  return (
    <div className="db">
      <aside className="db__list">
        <header className="db__list-head">
          <span>Connections</span>
          <button type="button" className="icon-btn" title="New connection" onClick={() => newConnection()}>
            +
          </button>
        </header>
        <div role="listbox" aria-label="Database connections" className="db__conns">
          {s.connections.map((c) => (
            <ConnectionRow key={c.id} c={c} active={c.id === id} connected={s.connected.includes(c.id)} running={Boolean(s.running[c.id])} />
          ))}
          {s.loaded && s.connections.length === 0 ? (
            <p className="muted pad">
              No connections yet.{' '}
              <button type="button" className="link" onClick={() => newConnection()}>
                Add one
              </button>
              .
            </p>
          ) : null}
        </div>
      </aside>
      {active && id !== null && s.showTables ? <TableList key={id} c={active} connected={s.connected.includes(id)} busy={Boolean(running)} /> : null}
      {history && id !== null ? <History id={id} onClose={() => setHistory(false)} /> : null}
      <section className="db__main">
        {active && id !== null ? (
          <>
            <div className="db__toolbar">
              <strong>{active.name}</strong>
              <span className="scm__spacer" />
              {output && !running ? <span className="muted">{summarize(output)}</span> : null}
              {running === 'connect' ? <span className="muted">Connecting…</span> : null}
              <button type="button" className="btn btn--small" aria-pressed={s.showTables} onClick={() => useDbStore.setState({ showTables: !s.showTables })}>
                {s.showTables ? 'Hide Tables' : 'Show Tables'}
              </button>
              <button type="button" className="btn btn--small" title="Queries you ran before" onClick={() => setHistory(true)}>
                History
              </button>
              <label className="db__limit">
                Rows
                <select value={s.maxRows} onChange={(e) => setMaxRows(Number(e.target.value))}>
                  {ROW_LIMITS.map((n) => (
                    <option key={n} value={n}>
                      {n.toLocaleString()}
                    </option>
                  ))}
                </select>
              </label>
              {running === 'query' ? (
                <button type="button" className="btn btn--small" onClick={() => void cancelQuery(id)}>
                  Cancel
                </button>
              ) : (
                <button type="button" className="btn btn--small btn--primary" disabled={Boolean(running)} title="Run (⌘Enter)" onClick={() => void runQuery(id)}>
                  ▶ Run
                </button>
              )}
            </div>
            <QueryEditor
              docKey={`${id}:${s.queryVersion}`}
              value={s.queries[id] ?? ''}
              language={queryLanguage(active.kind)}
              hint={active.kind === 'mongo' ? HINT.mongo : HINT.sql}
              onChange={(t) => setQuery(id, t)}
              onRun={() => void runQuery(id)}
            />
            <div className="db__results">
              {error ? <pre className="scm__error">{error}</pre> : null}
              {running === 'query' ? <p className="muted pad">Running…</p> : null}
              {output && !running ? (
                <>
                  {output.error ? <pre className="scm__error">{output.error}</pre> : null}
                  {output.results.length > 1 ? (
                    <div className="db__tabs" role="tablist">
                      {output.results.map((r, i) => (
                        <button
                          key={i}
                          type="button"
                          role="tab"
                          aria-selected={i === tab}
                          className={`sidebar__tab ${i === tab ? 'is-active' : ''}`}
                          onClick={() => setResultTab(id, i)}
                        >
                          {r.columns.length > 0 ? `Result ${i + 1}` : r.message !== null ? `Output ${i + 1}` : `Statement ${i + 1}`}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {result ? (
                    result.message !== null ? (
                      <pre className="db__message">{result.message}</pre>
                    ) : result.columns.length > 0 ? (
                      <>
                        <ResultGrid result={result} />
                        <footer className="db__footer">
                          <span className="muted">{rowsLabel(result)}</span>
                          <span className="scm__spacer" />
                          <button type="button" className="btn btn--small" onClick={() => void copyText(toTsv(result), 'the rows as TSV')}>
                            Copy as TSV
                          </button>
                          <button type="button" className="btn btn--small" title="A file for Excel, Numbers or Google Sheets" onClick={() => void saveCsv(active.name, result)}>
                            Save as CSV
                          </button>
                        </footer>
                      </>
                    ) : (
                      <p className="pad">{rowsLabel(result) || 'Done'}</p>
                    )
                  ) : !output.error ? (
                    <p className="muted pad">No results.</p>
                  ) : null}
                </>
              ) : null}
            </div>
          </>
        ) : (
          <p className="muted pad">{s.loaded ? 'Add a connection to run queries.' : 'Loading…'}</p>
        )}
      </section>
      {s.draft ? <ConnectionForm /> : null}
    </div>
  );
}
