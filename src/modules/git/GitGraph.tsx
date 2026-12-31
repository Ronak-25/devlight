import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { VirtualList } from '../../components/VirtualList';
import { gitService } from '../../services/git';
import { toIpcError } from '../../services/ipc';
import type { GitCommitDetails, GitLogCommit } from '../../types/ipc';
import { openFile } from '../editor/editorApi';
import { fileIconKey } from '../explorer/fileIcon';
import { baseName } from '../../utils/path';
import { copyText } from '../../utils/system';
import { openCommitOnGithub, useAccount } from './account';
import { closeGraph, openDiff } from './gitActions';
import { useGitStore } from './gitStore';
import { groupRefs, layoutGraph, linksBelow, parseRefs, type GraphLink, type GraphRow } from './graphLayout';

const ROW = 26;
const LANE = 16;
const PAD = 11;
/** Columns drawn before the graph is clipped (very wide histories). */
const MAX_LANES = 16;
const PAGE = 300;
const MAX_RELOAD = 1000;

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatDate = (unix: number): string => dateFormat.format(new Date(unix * 1000));

const x = (col: number): number => PAD + col * LANE;

type Pt = readonly [number, number];
const mix = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const pt = (p: Pt): string => `${p[0].toFixed(2)} ${p[1].toFixed(2)}`;

/**
 * Half of the dot-to-dot curve of a link (Git Graph's rounded style), starting at height `y0`:
 * the first half (`second` false) goes in the upper row, the second half in the lower one.
 */
function halfCurve(link: GraphLink, y0: number, second: boolean): string {
  const x1 = x(link.from);
  const x2 = x(link.to);
  if (x1 === x2) return second ? `M${x2} ${y0 + ROW / 2}V${y0 + ROW}` : `M${x1} ${y0}V${y0 + ROW / 2}`;
  // Cubic from dot to dot, vertical at both ends; split in two at t = 0.5 (de Casteljau).
  const p0: Pt = [x1, y0];
  const p1: Pt = [x1, y0 + ROW * 0.8];
  const p2: Pt = [x2, y0 + ROW * 0.2];
  const p3: Pt = [x2, y0 + ROW];
  const a = mix(p0, p1);
  const b = mix(p1, p2);
  const c = mix(p2, p3);
  const ab = mix(a, b);
  const bc = mix(b, c);
  const m = mix(ab, bc);
  return second ? `M${pt(m)}C${pt(bc)} ${pt(c)} ${pt(p3)}` : `M${pt(p0)}C${pt(a)} ${pt(ab)} ${pt(m)}`;
}

/** One row of the graph: lines in, the dot, lines out. */
function GraphCell({
  row,
  above,
  below,
  width,
  head,
}: {
  row: GraphRow;
  /** Links from the row above (drawn here as their second half). */
  above: GraphLink[];
  /** Links to the row below (drawn here as their first half). */
  below: GraphLink[];
  width: number;
  head: boolean;
}) {
  const mid = ROW / 2;
  return (
    <svg className="git-graph__svg" width={width} height={ROW} aria-hidden="true">
      {above.map((l, i) => (
        <path key={`t${i}`} className={`gc${l.color}`} d={halfCurve(l, mid - ROW, true)} />
      ))}
      {below.map((l, i) => (
        <path key={`b${i}`} className={`gc${l.color}`} d={halfCurve(l, mid, false)} />
      ))}
      <circle
        className={`gc${row.color} ${head ? 'is-head' : ''}`}
        cx={x(row.col)}
        cy={mid}
        r={head ? 4.5 : 4}
      />
    </svg>
  );
}

/** History of every branch as a graph (lazy chunk; git runs only while this view is open). */
export default function GitGraph() {
  const status = useGitStore((s) => s.status);
  const at = useGitStore((s) => s.repo);
  const name = useGitStore((s) => (s.repos.length > 1 ? s.repos.find((r) => r.root === s.repo)?.name : undefined));
  const [all, setCommits] = useState<GitLogCommit[]>([]);
  const wanted = useGitStore((s) => s.graphFind);
  const [words, setWords] = useState(wanted);
  /** What the search found; null: nothing is looked for. */
  const [found, setFound] = useState<{ commits: GitLogCommit[]; hasMore: boolean } | null>(null);
  const commits = found?.commits ?? all;
  const onGithub = useAccount((s) => s.repo === at && Boolean(s.now?.github));
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [details, setDetails] = useState<GitCommitDetails | null>(null);
  const loaded = useRef(0);

  const load = useCallback(async (skip: number, limit: number, append: boolean) => {
    setLoading(true);
    try {
      const page = await gitService.log(at, skip, limit);
      if (useGitStore.getState().repo !== at) return;
      setCommits((prev) => {
        const next = append ? [...prev, ...page.commits] : page.commits;
        loaded.current = next.length;
        return next;
      });
      setHasMore(page.hasMore);
      setError(null);
    } catch (e) {
      if (useGitStore.getState().repo === at) setError(toIpcError(e).message);
    } finally {
      if (useGitStore.getState().repo === at) setLoading(false);
    }
  }, [at]);

  // Asked for from an author of a line, with this view open or not.
  useEffect(() => setWords(wanted), [wanted]);

  useEffect(() => {
    const q = words.trim();
    if (!q) {
      setFound(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      gitService.searchLog(at, q, PAGE).then(
        (r) => {
          if (!alive) return;
          setFound(r);
          // The one commit that was asked for: its details at once.
          setSelected(r.commits.length === 1 ? 0 : null);
          setError(null);
        },
        (e: unknown) => alive && setError(toIpcError(e).message),
      );
    }, 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [at, words]);
  const search = (text: string): void => {
    setSelected(null);
    setWords(text);
  };

  // Another repository: nothing of the last one stays.
  useEffect(() => {
    loaded.current = 0;
    setCommits([]);
    setHasMore(false);
    setSelected(null);
    setError(null);
  }, [at]);


  // Reload when HEAD moves (commit, checkout, pull), not on every status refresh.
  const headKey = `${status?.branch.head ?? ''}@${status?.branch.oid ?? ''}`;
  useEffect(() => {
    if (headKey === '@') return; // the status is not read yet
    void load(0, Math.min(MAX_RELOAD, Math.max(PAGE, loaded.current)), false);
  }, [headKey, load]);

  // Commits picked out of the history have no lines between them.
  const rows = useMemo(() => (found ? [] : layoutGraph(all)), [found, all]);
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
    gitService.commitDetails(at, current.hash).then(
      (d) => alive && setDetails(d),
      (e: unknown) => alive && setError(toIpcError(e).message),
    );
    return () => {
      alive = false;
    };
  }, [at, current]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || useGitStore.getState().diffShown) return;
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
    else search(hash);
  };

  const repo = status?.repoRoot ?? null;

  return (
    <div className="git-graph" role="region" aria-label="Git Graph" style={{ ['--graph-w' as string]: `${graphWidth}px` }}>
      <header className="diff-view__header git-graph__header">
        <strong>Git Graph{name ? `: ${name}` : ''}</strong>
        <span className="muted">
          {commits.length}
          {(found ? found.hasMore : hasMore) ? '+' : ''} {found ? 'found' : `commit${commits.length === 1 ? '' : 's'}`} · all branches
        </span>
        <span className="scm__spacer" />
        <input
          type="search"
          className="input git-graph__find"
          placeholder="Search message, author or commit ID"
          aria-label="Search commits"
          spellCheck={false}
          value={words}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || !words) return;
            e.stopPropagation();
            search('');
          }}
        />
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
        {!loading && commits.length === 0 && !error ? <p className="pad muted">{found ? `No commit has “${words.trim()}” in its message, author or ID.` : 'No commits yet.'}</p> : null}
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
                  {row ? (
                    <GraphCell
                      row={row}
                      above={i > 0 ? linksBelow(rows, i - 1) : []}
                      below={linksBelow(rows, i)}
                      width={graphWidth}
                      head={c.hash === headOid}
                    />
                  ) : null}
                </span>
                <span className="git-graph__subject" title={c.subject}>
                  {groupRefs(parseRefs(c.refs)).map((r) => (
                    <span
                      key={`${r.kind}:${r.name}`}
                      className={`git-ref git-ref--${r.kind} ${r.current ? 'is-current' : ''}`}
                      style={{ ['--lane' as string]: `var(--graph-${row?.color ?? 0})` }}
                      title={
                        r.kind === 'tag'
                          ? `Tag ${r.name}`
                          : r.kind === 'remote'
                            ? `Remote branch ${r.name}`
                            : [`Branch ${r.name}${r.current ? ' (checked out)' : ''}`, ...r.remotes.map((o) => `${o}/${r.name}`)].join('\n')
                      }
                    >
                      <span className="git-ref__name">{r.name}</span>
                      {r.remotes.map((o) => (
                        <span key={o} className="git-ref__remote">
                          {o}
                        </span>
                      ))}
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
        {hasMore && !found ? (
          <div className="git-graph__more">
            <button type="button" className="btn btn--small" disabled={loading} onClick={() => void load(all.length, PAGE, true)}>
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
            {onGithub ? (
              <button type="button" className="btn btn--small" onClick={() => void openCommitOnGithub(at, current.hash)}>
                Open on GitHub
              </button>
            ) : null}
            <button type="button" className="btn btn--small" onClick={() => copyText(current.hash, 'the commit ID')}>
              Copy ID
            </button>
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
                      className="btn btn--small git-graph__changes"
                      title={`What changed in ${f.path}`}
                      onClick={() => openDiff({ repo: at, path: f.path, origPath: f.origPath, staged: false, conflicted: false, commit: { hash: details.hash, subject: current.subject } })}
                    >
                      Changes
                    </button>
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
