import { useMemo, type KeyboardEvent } from 'react';
import type { GitStatusEntry } from '../../types/ipc';
import { openFile } from '../editor/editorApi';
import { commit, discardChanges, fetchRemote, openDiff, openGraph, pull, push, stage, unstage } from './gitActions';
import { groupEntries, statusLetter, useGitStore } from './gitStore';

const MAX_ROWS_PER_GROUP = 1000;

/** Source Control sidebar view. Every git operation here runs only on a click. */
export function SourceControlView() {
  const view = useGitStore((s) => s.view);
  const status = useGitStore((s) => s.status);
  const busy = useGitStore((s) => s.busy);
  const error = useGitStore((s) => s.error);
  const remoteMessage = useGitStore((s) => s.remoteMessage);
  const message = useGitStore((s) => s.message);
  const amend = useGitStore((s) => s.amend);
  const groups = useMemo(() => groupEntries(status?.entries ?? []), [status]);

  if (view === 'unknown') return <p className="pad muted">Reading Git status…</p>;
  if (view === 'noGit') return <p className="pad muted">Git was not found on your PATH. Install it (for example with Xcode Command Line Tools) to use Source Control.</p>;
  if (view === 'noRepo' || !status) return <p className="pad muted">This folder is not in a Git repository. Run <code>git init</code> in the terminal to create one.</p>;

  const { branch } = status;
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void commit();
    }
  };
  const disabled = busy !== null;

  return (
    <div className="scm">
      <div className="scm__branch">
        <button
          type="button"
          className="btn btn--small"
          title={`${branch.head ?? 'Detached HEAD'} — switch or create a branch`}
          disabled={disabled}
          onClick={() => useGitStore.setState({ branchPicker: true })}
        >
          ⎇ {branch.head ?? `detached at ${branch.oid?.slice(0, 7) ?? '?'}`}
        </button>
        {branch.upstream ? (
          <span className="muted" title={`Upstream: ${branch.upstream}`}>
            ↑{branch.ahead} ↓{branch.behind}
          </span>
        ) : (
          <span className="muted">no upstream</span>
        )}
        <span className="scm__spacer" />
        <button type="button" className="icon-btn scm__graph-btn" title="Git Graph" onClick={openGraph}>
          Git Graph
        </button>
        <button type="button" className="icon-btn" title="Fetch (git fetch --prune)" disabled={disabled} onClick={() => void fetchRemote()}>
          ⟳
        </button>
        <button type="button" className="icon-btn" title="Pull (git pull)" disabled={disabled} onClick={() => void pull()}>
          ↓
        </button>
        <button
          type="button"
          className="icon-btn"
          title={branch.upstream ? 'Push (git push)' : 'Publish branch (git push --set-upstream)'}
          disabled={disabled || branch.head === null}
          onClick={() => void push()}
        >
          ↑
        </button>
      </div>
      {status.operation ? (
        <p className="scm__note">
          A {status.operation} is in progress. Resolve conflicts, stage the files, then commit (or abort it in the terminal).
        </p>
      ) : null}
      <div className="scm__commit">
        <textarea
          className="input scm__message"
          placeholder={`Message (⌘Enter to commit on "${branch.head ?? 'HEAD'}")`}
          value={message}
          rows={3}
          spellCheck
          onChange={(e) => useGitStore.setState({ message: e.target.value })}
          onKeyDown={onKey}
          aria-label="Commit message"
        />
        <div className="scm__commit-row">
          <button type="button" className="btn btn--primary" disabled={disabled} onClick={() => void commit()}>
            {amend ? 'Amend Commit' : 'Commit'}
          </button>
          <label className="muted scm__amend">
            <input type="checkbox" checked={amend} onChange={(e) => useGitStore.setState({ amend: e.target.checked })} /> Amend
          </label>
        </div>
      </div>
      {busy ? <p className="scm__note muted">{busy}</p> : null}
      {error ? <pre className="scm__error">{error}</pre> : null}
      {remoteMessage && !error ? (
        <pre className="scm__output" onClick={() => useGitStore.setState({ remoteMessage: null })} title="Click to dismiss">
          {remoteMessage}
        </pre>
      ) : null}
      <div className="scm__lists">
        <Group title="Merge Conflicts" entries={groups.conflicts} side="worktree" action="stage" disabled={disabled} />
        <Group title="Staged Changes" entries={groups.staged} side="index" action="unstage" disabled={disabled} />
        <Group title="Changes" entries={groups.changes} side="worktree" action="stage" disabled={disabled} discard />
        <Group title="Untracked" entries={groups.untracked} side="worktree" action="stage" disabled={disabled} discard />
        {status.entries.length === 0 ? <p className="pad muted">No changes.</p> : null}
        {status.truncated ? <p className="pad muted">Showing the first 10,000 changes.</p> : null}
      </div>
    </div>
  );
}

function Group(props: {
  title: string;
  entries: GitStatusEntry[];
  side: 'index' | 'worktree';
  action: 'stage' | 'unstage';
  disabled: boolean;
  /** Offer VS Code's Discard Changes (working-tree groups). */
  discard?: boolean;
}) {
  const { title, entries, side, action, disabled, discard = false } = props;
  if (entries.length === 0) return null;
  const apply = (list: GitStatusEntry[]): void => void (action === 'stage' ? stage(list) : unstage(list));
  return (
    <section className="scm__group">
      <div className="scm__group-head">
        <span>{title}</span>
        <span className="count">{entries.length}</span>
        <span className="scm__spacer" />
        {discard ? (
          <button
            type="button"
            className="icon-btn scm__act scm__act--discard"
            disabled={disabled}
            title="Discard All Changes"
            aria-label={`Discard all ${title.toLowerCase()}`}
            onClick={() => void discardChanges(entries)}
          />
        ) : null}
        <button
          type="button"
          className={`icon-btn scm__act scm__act--${action}`}
          disabled={disabled}
          title={action === 'stage' ? 'Stage All Changes' : 'Unstage All Changes'}
          aria-label={action === 'stage' ? 'Stage all' : 'Unstage all'}
          onClick={() => apply(entries)}
        />
      </div>
      {entries.slice(0, MAX_ROWS_PER_GROUP).map((e) => {
        const slash = e.path.lastIndexOf('/');
        const name = e.path.slice(slash + 1);
        const dir = slash > 0 ? e.path.slice(0, slash) : '';
        const letter = statusLetter(e, side);
        return (
          <div
            key={`${side}:${e.path}`}
            className="search-row scm__row"
            title={e.origPath ? `${e.origPath} → ${e.path}` : e.path}
            onClick={() => openDiff({ path: e.path, origPath: e.origPath, staged: side === 'index', conflicted: e.kind === 'unmerged' })}
          >
            <span className={`scm__name ${letter === 'D' ? 'is-deleted' : ''}`}>{name}</span>
            <span className="muted scm__dir">{dir}</span>
            <span className="scm__row-actions">
              <button
                type="button"
                className="icon-btn scm__act scm__act--open"
                title="Open File"
                aria-label={`Open ${name}`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  const root = useGitStore.getState().status?.repoRoot;
                  if (root) void openFile(`${root}/${e.path}`);
                }}
                disabled={letter === 'D'}
              />
              {discard ? (
                <button
                  type="button"
                  className="icon-btn scm__act scm__act--discard"
                  disabled={disabled}
                  title="Discard Changes"
                  aria-label={`Discard changes in ${name}`}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    void discardChanges([e]);
                  }}
                />
              ) : null}
              <button
                type="button"
                className={`icon-btn scm__act scm__act--${action}`}
                disabled={disabled}
                title={action === 'stage' ? 'Stage Changes' : 'Unstage Changes'}
                aria-label={`${action === 'stage' ? 'Stage' : 'Unstage'} ${name}`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  apply([e]);
                }}
              />
            </span>
            <span className={`scm__letter is-${letter}`}>{letter}</span>
          </div>
        );
      })}
      {entries.length > MAX_ROWS_PER_GROUP ? <p className="pad muted">{entries.length - MAX_ROWS_PER_GROUP} more not shown.</p> : null}
    </section>
  );
}
