import './todos.scss';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toIpcError } from '../../services/ipc';
import { useWorkspaceStore } from '../../stores/workspace';
import { baseName, parentPath, relativeTo } from '../../utils/path';
import { openFile } from '../editor/editorApi';
import { docs, onDocEvent } from '../editor/registry';
import { clearBookmarks, toggleBookmark, useBookmarks } from './bookmarks';
import { findTodos, type Found, type Todo } from './todos';

const MAX_ROWS = 2000;

/** Bookmarked lines, and every TODO, FIXME, HACK and XXX note in the project. */
export default function TodosView() {
  const root = useWorkspaceStore((s) => s.current?.root ?? '');
  const files = useBookmarks((s) => s.files);
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const run = useRef(0);

  const load = useCallback(async () => {
    const me = ++run.current;
    setBusy(true);
    try {
      const got = await findTodos();
      if (me !== run.current) return;
      setFound((old) => (got.stopped && old ? { ...old, stopped: true } : got));
      setError(null);
    } catch (e) {
      if (me === run.current) setError(toIpcError(e).message);
    } finally {
      if (me === run.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onDocEvent((e) => {
      if (e.type !== 'saved') return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 1000);
    });
    return () => {
      stop();
      clearTimeout(timer);
      run.current += 1;
    };
  }, [load, root]);

  const marks = useMemo(
    () =>
      Object.keys(files)
        .sort()
        .flatMap((path) =>
          files[path]!.map((b) => {
            const doc = docs.get(path)?.latest.doc;
            return { path, line: b.line, text: (doc && b.line <= doc.lines ? doc.line(b.line).text.trim() : b.text) || 'Empty line' };
          }),
        ),
    [files],
  );
  const words = filter.trim().toLowerCase();
  const byFile = useMemo(() => {
    const out = new Map<string, Todo[]>();
    for (const t of found?.items ?? []) {
      if (words && !`${t.tag} ${t.text} ${t.relPath}`.toLowerCase().includes(words)) continue;
      const list = out.get(t.path);
      if (list) list.push(t);
      else out.set(t.path, [t]);
    }
    return [...out.values()];
  }, [found, words]);
  const total = byFile.reduce((n, l) => n + l.length, 0);
  let rows = 0;

  return (
    <div className="tasks-view todos">
      <div className="tasks-view__bar">
        <button type="button" className="btn btn--small" disabled={busy} onClick={() => void load()}>
          {busy ? 'Looking…' : 'Refresh'}
        </button>
        <span className="muted" role="status">
          {found ? `${total} ${total === 1 ? 'note' : 'notes'} in ${byFile.length} ${byFile.length === 1 ? 'file' : 'files'}` : 'Looking for TODO, FIXME, HACK and XXX…'}
          {found?.stopped ? '. A search took its place; refresh to finish.' : found?.truncated ? '. There are more than can be shown.' : ''}
        </span>
        <input className="input todos__filter" type="search" placeholder="Filter notes" aria-label="Filter notes" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      {error ? <p className="pad error-text">{error}</p> : null}
      {marks.length > 0 ? (
        <section aria-label="Bookmarks">
          <h3 className="todos__title">
            Bookmarks
            <button type="button" className="todos__clear" onClick={clearBookmarks}>
              Remove All
            </button>
          </h3>
          {marks.map((b) => (
            <div key={`${b.path}:${b.line}`} className="todos__row">
              <button type="button" className="todos__go" onClick={() => void openFile(b.path, { line: b.line })}>
                <span className="todos__mark" aria-hidden="true" />
                <span className="todos__code">{b.text}</span>
                <span className="muted todos__at" title={root ? relativeTo(b.path, root) : b.path}>{`${baseName(b.path)}:${b.line}`}</span>
              </button>
              <button type="button" className="icon-btn todos__remove" title="Remove Bookmark" aria-label={`Remove the bookmark at ${baseName(b.path)} line ${b.line}`} onClick={() => toggleBookmark(b.path, b.line)}>
                ×
              </button>
            </div>
          ))}
        </section>
      ) : null}
      {byFile.map((list) => {
        const first = list[0]!;
        if (rows >= MAX_ROWS) return null;
        return (
          <section key={first.path} aria-label={first.relPath}>
            <h3 className="todos__title" title={first.relPath}>
              {baseName(first.relPath)}
              <span className="muted">{parentPath(first.relPath) === first.relPath ? '' : parentPath(first.relPath)}</span>
            </h3>
            {list.map((t) =>
              rows++ >= MAX_ROWS ? null : (
                <div key={t.line} className="todos__row">
                  <button type="button" className="todos__go" onClick={() => void openFile(t.path, { line: t.line })}>
                    <span className={`todos__tag is-${t.tag.toLowerCase()}`}>{t.tag}</span>
                    <span className="todos__text">{t.text || 'No text'}</span>
                    <span className="muted todos__at">{t.line}</span>
                  </button>
                </div>
              ),
            )}
          </section>
        );
      })}
      {found && total === 0 && !busy ? <p className="pad muted">{words ? 'No note matches.' : 'No TODO or FIXME notes in this project.'}</p> : null}
      {marks.length === 0 && !words ? <p className="pad muted">⌥⌘K marks the line you are on; ⌥⌘J goes to the next one.</p> : null}
    </div>
  );
}
