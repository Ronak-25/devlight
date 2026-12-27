import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { VirtualList } from '../../components/VirtualList';
import { gitService } from '../../services/git';
import { toIpcError } from '../../services/ipc';
import type { GitFileCommit } from '../../types/ipc';
import { baseName, parentPath } from '../../utils/path';
import { closeFileHistory, openDiff } from './gitActions';
import { useGitStore } from './gitStore';

const ROW = 30;
const PAGE = 200;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const WHAT: Readonly<Record<string, string>> = { A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', M: 'Changed', T: 'Changed' };

/** Every commit that changed one file; picking one shows what it changed. Lazy chunk. */
export default function FileHistory({ repo, path }: { repo: string; path: string }) {
  const oid = useGitStore((s) => (s.repo === repo ? s.status?.branch.oid : undefined) ?? null);
  const [commits, setCommits] = useState<GitFileCommit[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const seq = useRef(0);

  const load = useCallback(
    async (skip: number, limit: number) => {
      const id = ++seq.current;
      setLoading(true);
      try {
        const page = await gitService.fileLog(repo, path, skip, limit);
        if (id !== seq.current) return;
        setCommits((had) => (skip > 0 ? [...had, ...page.commits] : page.commits));
        setHasMore(page.hasMore);
        setError(null);
      } catch (e) {
        if (id === seq.current) setError(toIpcError(e).message);
      } finally {
        if (id === seq.current) setLoading(false);
      }
    },
    [repo, path],
  );

  // Read again when the branch moves (a commit, a pull).
  useEffect(() => {
    setSelected(null);
    void load(0, PAGE);
    return () => void seq.current++;
  }, [load, oid]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && !useGitStore.getState().diffShown) closeFileHistory();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const show = (i: number): void => {
    const c = commits[i];
    if (!c) return;
    setSelected(i);
    openDiff({
      repo,
      path: c.file.path,
      origPath: c.file.origPath,
      staged: false,
      conflicted: false,
      commit: { hash: c.hash, subject: c.subject },
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setSelected((i) => Math.max(0, Math.min(commits.length - 1, (i ?? -1) + step)));
    } else if (e.key === 'Enter' && selected !== null) show(selected);
    else return;
    e.preventDefault();
  };

  return (
    <div className="file-history" role="region" aria-label={`History of ${path}`}>
      <header className="diff-view__header">
        <strong>History of {baseName(path)}</strong>
        <span className="diff-view__dir">{parentPath(path)}</span>
        <span className="scm__spacer" />
        {commits.length > 0 ? (
          <span className="muted">
            {commits.length}
            {hasMore ? '+' : ''} {commits.length === 1 ? 'version' : 'versions'}
          </span>
        ) : null}
        <button type="button" className="icon-btn diff-view__close" title="Close (Esc)" aria-label="Close" onClick={closeFileHistory} />
      </header>
      {error ? <p className="pad error-text">{error}</p> : null}
      {!error && commits.length === 0 ? (
        <p className="pad muted">{loading ? 'Reading the history…' : 'No commit has this file yet. Its history starts with the first one.'}</p>
      ) : null}
      <VirtualList
        items={commits}
        rowHeight={ROW}
        getKey={(c) => c.hash}
        revealIndex={selected}
        ariaLabel={`Versions of ${baseName(path)}`}
        role="listbox"
        className="file-history__list"
        onKeyDown={onKeyDown}
        renderRow={(c, i) => (
          <div
            className={`file-history__row ${i === selected ? 'is-selected' : ''}`}
            role="option"
            aria-selected={i === selected}
            title={`${c.subject}\n${c.author}, ${dateFormat.format(new Date(c.time * 1000))}\nClick to see what it changed`}
            onClick={() => show(i)}
          >
            <span className="file-history__subject">
              <span className="file-history__text">{c.subject}</span>
              {c.file.status !== 'M' ? (
                <span className="file-history__what">
                  {WHAT[c.file.status] ?? 'Changed'}
                  {c.file.origPath ? ` from ${baseName(c.file.origPath)}` : ''}
                </span>
              ) : null}
            </span>
            <span className="git-graph__author">{c.author}</span>
            <span className="git-graph__date">{dateFormat.format(new Date(c.time * 1000))}</span>
            <span className="git-graph__hash">{c.hash.slice(0, 7)}</span>
          </div>
        )}
      />
      {hasMore ? (
        <div className="git-graph__more">
          <button type="button" className="btn btn--small" disabled={loading} onClick={() => void load(commits.length, PAGE)}>
            {loading ? 'Loading…' : 'Load older versions'}
          </button>
        </div>
      ) : null}
    </div>
  );
}
