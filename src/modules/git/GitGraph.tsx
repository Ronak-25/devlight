import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { VirtualList } from '../../components/VirtualList';
import { gitService } from '../../services/git';
import { toIpcError } from '../../services/ipc';
import type { GitCommitDetails, GitLogCommit } from '../../types/ipc';
import { openFile } from '../editor/editorApi';
import { fileIconKey } from '../explorer/fileIcon';
import { baseName } from '../../utils/path';
import { closeGraph } from './gitActions';
import { useGitStore } from './gitStore';
import { layoutGraph, parseRefs, type GraphRow } from './graphLayout';

const ROW = 26;
const LANE = 14;
const PAD = 11;
/** Columns drawn before the graph is clipped (very wide histories). */
const MAX_LANES = 16;
const PAGE = 300;
const MAX_RELOAD = 1000;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatDate = (unix: number): string => dateFormat.format(new Date(unix * 1000));

const x = (col: number): number => PAD + col * LANE;

function curve(x1: number, y1: number, x2: number, y2: number): string {
  if (x1 === x2) return `M${x1} ${y1}V${y2}`;
  return `M${x1} ${y1}C${x1} ${y2} ${x2} ${y1} ${x2} ${y2}`;
}

/** One row of the graph: lines in, the dot, lines out. */
function GraphCell({ row, width, head, merge }: { row: GraphRow; width: number; head: boolean; merge: boolean }) {
  const mid = ROW / 2;
  return (
    <svg className="git-graph__svg" width={width} height={ROW} aria-hidden="true">
      {row.top.map((e, i) => (
        <path key={`t${i}`} className={`gc${e.color}`} d={curve(x(e.from), 0, x(e.to), mid)} />
      ))}
      {row.bottom.map((e, i) => (
        <path key={`b${i}`} className={`gc${e.color}`} d={curve(x(e.from), mid, x(e.to), ROW)} />
      ))}
      <circle
        className={`gc${row.color} ${head ? 'is-head' : ''}`}
        cx={x(row.col)}
        cy={mid}
        r={head ? 4.5 : merge ? 3 : 4}
      />
    </svg>
  );
}

/** History of every branch as a graph (lazy chunk; git runs only while this view is open). */
export default function GitGraph() {
  const status = useGitStore((s) => s.status);
  const [commits, setCommits] = useState<GitLogCommit[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [details, setDetails] = useState<GitCommitDetails | null>(null);
  const loaded = useRef(0);

  const load = useCallback(async (skip: number, limit: number, append: boolean) => {
    setLoading(true);
    try {
      const page = await gitService.log(skip, limit);
      setCommits((prev) => {
        const next = append ? [...prev, ...page.commits] : page.commits;
        loaded.current = next.length;
        return next;
      });
      setHasMore(page.hasMore);
      setError(null);
    } catch (e) {
      setError(toIpcError(e).message);
    } finally {
      setLoading(false);
    }
  }, []);

  // Reload when HEAD moves (commit, checkout, pull), not on every status refresh.
  const headKey = `${status?.branch.head ?? ''}@${status?.branch.oid ?? ''}`;
  useEffect(() => {
    void load(0, Math.min(MAX_RELOAD, Math.max(PAGE, loaded.current)), false);
  }, [headKey, load]);

  const rows = useMemo(() => layoutGraph(commits), [commits]);
  const lanes = useMemo(() => Math.min(MAX_LANES, rows.reduce((m, r) => Math.max(m, r.width), 1)), [rows]);
  const graphWidth = PAD * 2 + (lanes - 1) * LANE;
  const headOid = status?.branch.oid ?? null;
  const current = selected !== null ? commits[selected] : undefined;

  // Details of the selected commit (one call per selection).
  useEffect(() => {
    if (!current) {
      setDetails(null);
      return;
    }
    let alive = true;
    gitService.commitDetails(current.hash).then(
      (d) => alive && setDetails(d),
      (e: unknown) => alive && setError(toIpcError(e).message),
    );
    return () => {
      alive = false;
    };
  }, [current]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape' || useGitStore.getState().diff) return;
      if (selected !== null) setSelected(null);
      else closeGraph();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selected]);

  const onListKey = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const step = e.key === 'ArrowDown' ? 1 : -1;
    setSelected((i) => Math.max(0, Math.min(commits.length - 1, (i ?? -1) + step)));
  };

  const selectHash = (hash: string): void => {
    const i = commits.findIndex((c) => c.hash === hash);
    if (i >= 0) setSelected(i);
  };

  const repo = status?.repoRoot ?? null;

  return (
    <div className="git-graph" role="region" aria-label="Git Graph" style={{ ['--graph-w' as string]: `${graphWidth}px` }}>
      <header className="diff-view__header git-graph__header">
        <strong>Git Graph</strong>
        <span className="muted">
          {commits.length} commit{commits.length === 1 ? '' : 's'}
          {hasMore ? '+' : ''} · all branches
        </span>
        <span className="scm__spacer" />
        <button
          type="button"
          className="btn btn--small"
          disabled={loading}
          onClick={() => void load(0, Math.min(MAX_RELOAD, Math.max(PAGE, loaded.current)), false)}
        >
          Refresh
        </button>
        <button type="button" className="icon-btn" title="Close (Esc)" onClick={closeGraph}>
          ✕
        </button>
      </header>
      {error ? <p className="pad error-text">{error}</p> : null}
      <div className="git-graph__cols" aria-hidden="true">
        <span className="git-graph__g" />
        <span className="git-graph__subject">Description</span>
        <span className="git-graph__author">Author</span>
        <span className="git-graph__date">Date</span>
        <span className="git-graph__hash">Commit</span>
      </div>
      <div className="git-graph__body">
        {!loading && commits.length === 0 && !error ? <p className="pad muted">No commits yet.</p> : null}
        <VirtualList
          items={commits}
          rowHeight={ROW}
          getKey={(c) => c.hash}
          revealIndex={selected}
          ariaLabel="Commits"
          role="listbox"
          className="git-graph__list"
          onKeyDown={onListKey}
          renderRow={(c, i) => {
            const row = rows[i];
            return (
              <div
                className={`git-graph__row ${i === selected ? 'is-selected' : ''} ${c.hash === headOid ? 'is-head' : ''}`}
                role="option"
                aria-selected={i === selected}
                onClick={() => setSelected(i === selected ? null : i)}
              >
                <span className="git-graph__g">
                  {row ? <GraphCell row={row} width={graphWidth} head={c.hash === headOid} merge={c.parents.length > 1} /> : null}
                </span>
                <span className="git-graph__subject" title={c.subject}>
                  {parseRefs(c.refs).map((r) => (
                    <span key={`${r.kind}:${r.name}`} className={`git-ref git-ref--${r.kind} ${r.current ? 'is-current' : ''}`}>
                      {r.name}
                    </span>
                  ))}
                  <span className="git-graph__text">{c.subject}</span>
                </span>
                <span className="git-graph__author" title={c.author}>
                  {c.author}
                </span>
                <span className="git-graph__date">{formatDate(c.time)}</span>
                <span className="git-graph__hash">{c.hash.slice(0, 7)}</span>
              </div>
            );
          }}
        />
        {hasMore ? (
          <div className="git-graph__more">
            <button type="button" className="btn btn--small" disabled={loading} onClick={() => void load(commits.length, PAGE, true)}>
              {loading ? 'Loading…' : 'Load more commits'}
            </button>
          </div>
        ) : null}
      </div>
      {current ? (
        <section className="git-graph__details" aria-label="Commit details">
          <header>
            <strong>{current.subject}</strong>
            <span className="scm__spacer" />
            <button type="button" className="icon-btn" title="Close details" onClick={() => setSelected(null)}>
              ✕
            </button>
          </header>
          {details && details.hash === current.hash ? (
            <div className="git-graph__details-body">
              <dl className="git-graph__meta">
                <dt>Commit</dt>
                <dd className="mono">{details.hash}</dd>
                <dt>Parents</dt>
                <dd className="mono">
                  {details.parents.length === 0
                    ? '—'
                    : details.parents.map((p) => (
                        <button key={p} type="button" className="link" onClick={() => selectHash(p)}>
                          {p.slice(0, 7)}
                        </button>
                      ))}
                </dd>
                <dt>Author</dt>
                <dd>
                  {details.author} &lt;{details.authorEmail}&gt; · {formatDate(details.authorTime)}
                </dd>
                {details.committer !== details.author ? (
                  <>
                    <dt>Committer</dt>
                    <dd>
                      {details.committer} · {formatDate(details.commitTime)}
                    </dd>
                  </>
                ) : null}
              </dl>
              {details.message.includes('\n') ? <pre className="git-graph__message">{details.message}</pre> : null}
              <h3>
                {details.files.length}
                {details.truncated ? '+' : ''} file{details.files.length === 1 ? '' : 's'} changed
              </h3>
              <ul className="git-graph__files">
                {details.files.map((f) => (
                  <li key={`${f.status}:${f.path}`}>
                    <button
                      type="button"
                      className="git-graph__file"
                      disabled={!repo || f.status === 'D'}
                      title={f.status === 'D' ? 'Deleted in this commit' : `Open ${f.path}`}
                      onClick={() => {
                        if (!repo) return;
                        void openFile(`${repo}/${f.path}`);
                        closeGraph();
                      }}
                    >
                      <span className="tree-row__icon" data-icon={fileIconKey(baseName(f.path), 'file', false)} aria-hidden="true" />
                      <span className="git-graph__file-name">{baseName(f.path)}</span>
                      <span className="muted git-graph__file-dir">
                        {f.origPath ? `${f.origPath} → ` : ''}
                        {f.path}
                      </span>
                      <span className={`git-graph__status s-${f.status}`}>{f.status}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="pad muted">Loading…</p>
          )}
        </section>
      ) : null}
    </div>
  );
}
