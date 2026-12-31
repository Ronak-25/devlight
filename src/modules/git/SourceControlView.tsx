import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { GitStatusEntry } from '../../types/ipc';
import { openContextMenu, type MenuItem } from '../../components/ContextMenu';
import { copyText, REVEAL_LABEL, revealInFinder } from '../../utils/system';
import { notify } from '../../stores/notify';
import { setSidebar } from '../../stores/ui';
import { openFile } from '../editor/editorApi';
import { fileIconKey } from '../explorer/fileIcon';
import { expandDir, selectPath } from '../explorer/explorerStore';
import {
  abortOperation,
  commit,
  continueOperation,
  discardChanges,
  fetchRemote,
  openConflict,
  openCreateBranchFrom,
  openDiff,
  openFileHistory,
  openGraph,
  openPullRequests,
  popStash,
  promptCreateBranch,
  pull,
  push,
  refreshAll,
  refreshStatus,
  selectRepo,
  stage,
  stashChanges,
  sync,
  undoLastCommit,
  unstage,
} from './gitActions';
import { useWriting, writeMessage } from './commitMessage';
import { openAccounts, useAccount } from './account';
import { groupEntries, statusLetter, useGitStore } from './gitStore';

const MAX_ROWS_PER_GROUP = 1000;
const MAX_MESSAGE_ROWS = 10;

const LETTER_TITLE: Record<string, string> = {
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  U: 'Untracked',
  '!': 'Conflict',
};

/** Who the next push and commit are by, where both could be someone else. */
function AccountLine() {
  const at = useGitStore((s) => s.repo);
  const now = useAccount((s) => (s.repo === at ? s.now : null));
  if (!now?.github) return null;
  return (
    <button type="button" className="scm__account" title={`Pushes to ${now.github} as ${now.login ?? 'this Mac’s own sign-in'}\nCommits by ${now.name ?? '?'} <${now.email ?? 'no email set'}>\nClick to change`} aria-label="GitHub account" onClick={openAccounts}>
      <span className="scm__account-name">{now.login ?? 'Choose GitHub account'}</span>
      {now.email ? <span className="scm__account-mail">{now.email}</span> : null}
    </button>
  );
}

/** Asks Claude for the commit message, only when clicked. */
function WriteMessage() {
  const writing = useWriting((s) => s.id !== null);
  return (
    <button
      type="button"
      className={`icon-btn scm__write ${writing ? 'is-busy' : ''}`}
      title={writing ? 'Claude is writing: click to stop' : 'Write the message with Claude'}
      aria-label={writing ? 'Stop writing the message' : 'Write the message with Claude'}
      onClick={() => void writeMessage()}
    />
  );
}

/** The project's repositories, when there are several: the one picked is shown below. */
function Repositories() {
  const repos = useGitStore((s) => s.repos);
  const repo = useGitStore((s) => s.repo);
  const busy = useGitStore((s) => s.busy !== null);
  if (repos.length < 2) return null;
  return (
    <div className="scm__repos" role="listbox" aria-label="Repositories">
      {repos.map((r) => (
        <button
          key={r.root}
          type="button"
          role="option"
          aria-selected={r.root === repo}
          className="scm__repo"
          title={`${r.root}\nBranch: ${r.branch ?? 'detached HEAD'}`}
          disabled={busy && r.root !== repo}
          onClick={() => selectRepo(r.root)}
        >
          <span className="scm__repo-name">{r.name}</span>
          <span className="scm__repo-branch">{r.branch ?? 'detached'}</span>
        </button>
      ))}
    </div>
  );
}

/** Source Control sidebar view: the repositories, then the one picked. */
export function SourceControlView() {
  return (
    <>
      <Repositories />
      <RepositoryView />
    </>
  );
}

/** One repository, laid out like VS Code's. Every git operation runs only on a click. */
function RepositoryView() {
  const view = useGitStore((s) => s.view);
  const status = useGitStore((s) => s.status);
  const busy = useGitStore((s) => s.busy);
  const error = useGitStore((s) => s.error);
  const statusError = useGitStore((s) => s.statusError);
  const remoteMessage = useGitStore((s) => s.remoteMessage);
  const message = useGitStore((s) => s.message);
  const amend = useGitStore((s) => s.amend);
  const groups = useMemo(() => groupEntries(status?.entries ?? []), [status]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const box = useRef<HTMLTextAreaElement>(null);

  // The message box grows with its text (1 to 10 lines), as in VS Code.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    const line = parseFloat(getComputedStyle(el).lineHeight) || 18;
    const max = line * MAX_MESSAGE_ROWS + 14;
    el.style.height = `${Math.min(el.scrollHeight + 2, max)}px`;
    el.style.overflowY = el.scrollHeight + 2 > max ? 'auto' : 'hidden';
  }, [message, view]);

  // Never stay on "Reading Git status…": if no read is under way when the view shows, start one.
  useEffect(() => {
    if (view === 'unknown' && !statusError) void refreshStatus();
  }, [view, statusError]);

  if (view === 'unknown' && statusError)
    return (
      <div className="scm__empty scm__empty--page" role="alert">
        <strong>Could not read the Git status</strong>
        <p className="muted">{statusError}</p>
        <button
          type="button"
          className="btn btn--small"
          onClick={() => {
            useGitStore.setState({ statusError: null });
            void refreshAll();
          }}
        >
          Try Again
        </button>
      </div>
    );
  if (view === 'unknown') return <p className="pad muted">Reading Git status…</p>;
  if (view === 'noGit')
    return <Empty title="Git is not installed" text="Install Git (for example with the Xcode Command Line Tools) to use Source Control." />;
  if (view === 'noRepo' || !status)
    return <Empty title="No Git repository" text="Neither this folder nor the folders in it are a Git repository. Run git init in the terminal to create one." />;

  const { branch } = status;
  const disabled = busy !== null;
  // Untracked files are listed with the other changes (VS Code's default), marked U.
  const changes = [...groups.changes, ...groups.untracked].sort((a, b) => a.path.localeCompare(b.path));
  const total = groups.conflicts.length + groups.staged.length + changes.length;
  const branchName = branch.head ?? `detached at ${branch.oid?.slice(0, 7) ?? '?'}`;

  // The main button follows VS Code: Commit while there is something to commit, otherwise
  // Publish Branch or Sync Changes when the branch has something to exchange with its remote.
  const main: { label: string; title: string; icon: string; run: () => void; enabled: boolean } = amend
    ? { label: 'Amend Commit', title: 'Amend the last commit (⌘↵)', icon: 'check', run: () => void commit(), enabled: true }
    : total > 0 || message.trim()
      ? { label: 'Commit', title: `Commit on “${branchName}” (⌘↵)`, icon: 'check', run: () => void commit(), enabled: total > 0 }
      : !branch.upstream && branch.head
        ? { label: 'Publish Branch', title: `Publish “${branch.head}” to the remote`, icon: 'cloud', run: () => void push(), enabled: true }
        : branch.ahead > 0 || branch.behind > 0
          ? {
              label: `Sync Changes ${branch.behind > 0 ? `${branch.behind}↓ ` : ''}${branch.ahead > 0 ? `${branch.ahead}↑` : ''}`.trim(),
              title: `Pull ${branch.behind} and push ${branch.ahead} commits`,
              icon: 'sync',
              run: () => void sync(),
              enabled: true,
            }
          : { label: 'Commit', title: 'Nothing to commit', icon: 'check', run: () => void commit(), enabled: false };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void commit();
    }
  };

  const commitMenu = (e: MouseEvent<HTMLElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu(r.left, r.bottom + 4, [
      { label: 'Commit', run: () => void commit(), disabled },
      { label: 'Commit & Push', run: () => void commit('push'), disabled: disabled || !branch.head },
      { label: 'Commit & Sync', run: () => void commit('sync'), disabled: disabled || !branch.upstream },
      'separator',
      amend
        ? { label: 'Cancel Amend', run: () => useGitStore.setState({ amend: false }) }
        : { label: 'Commit (Amend)', run: () => useGitStore.setState({ amend: true }), disabled },
      { label: 'Undo Last Commit', run: () => void undoLastCommit(), disabled: disabled || !branch.oid },
    ]);
  };

  const moreMenu = (e: MouseEvent<HTMLElement>): void => {
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenu(Math.max(8, r.right - 210), r.bottom + 4, [
      { label: 'Pull', run: () => void pull(), disabled: disabled || !branch.upstream },
      { label: branch.upstream ? 'Push' : 'Publish Branch', run: () => void push(), disabled: disabled || !branch.head },
      { label: 'Sync', run: () => void sync(), disabled: disabled || !branch.head },
      { label: 'Fetch', run: () => void fetchRemote(), disabled },
      'separator',
      { label: 'Stash (Include Untracked)', run: () => void stashChanges(), disabled: disabled || total === 0 },
      { label: 'Pop Latest Stash', run: () => void popStash(), disabled },
      'separator',
      { label: 'Undo Last Commit', run: () => void undoLastCommit(), disabled: disabled || !branch.oid },
      { label: 'Copy Branch Name', run: () => copyText(branch.head ?? '', 'the branch name'), disabled: !branch.head },
      { label: 'Switch Branch…', run: () => useGitStore.setState({ branchPicker: true, branchFrom: false }), disabled },
      { label: 'Create Branch…', run: () => void promptCreateBranch(), disabled: disabled || !branch.oid },
      { label: 'Create Branch From…', run: openCreateBranchFrom, disabled: disabled || !branch.oid },
      'separator',
      { label: 'Pull Requests…', run: openPullRequests },
      { label: 'GitHub Accounts…', run: openAccounts },
      { label: 'Open Git Graph', run: () => openGraph() },
      { label: 'Refresh', run: () => void refreshAll() },
    ]);
  };

  const toggle = (id: string): void => setCollapsed((c) => ({ ...c, [id]: !c[id] }));

  return (
    <div className="scm">
      <div className="scm__toolbar" role="toolbar" aria-label="Source Control actions">
        <button type="button" className="icon-btn scm__tool scm__tool--commit" title="Commit (⌘↵)" aria-label="Commit" disabled={disabled} onClick={() => void commit()} />
        <button type="button" className="icon-btn scm__tool scm__tool--refresh" title="Refresh" aria-label="Refresh" onClick={() => void refreshAll()} />
        <button type="button" className="icon-btn scm__tool scm__graph-btn" title="Git Graph" aria-label="Git Graph" onClick={() => openGraph()} />
        <button type="button" className="icon-btn scm__tool scm__tool--pulls" title="Pull Requests" aria-label="Pull Requests" onClick={openPullRequests} />
        <button type="button" className="icon-btn scm__tool scm__tool--more" title="More Actions…" aria-label="More Actions" onClick={moreMenu} />
      </div>
      <div className={`scm__progress ${busy ? 'is-on' : ''}`} aria-hidden="true" />

      <div className="scm__branch">
        <button
          type="button"
          className="scm__branch-btn"
          title={`${branch.head ?? 'Detached HEAD'} — switch or create a branch`}
          disabled={disabled}
          onClick={() => useGitStore.setState({ branchPicker: true })}
        >
          <span className="scm__branch-name">{branchName}</span>
        </button>
        {branch.upstream ? (
          <button
            type="button"
            className="scm__sync"
            title={`Synchronize with ${branch.upstream}: pull ${branch.behind}, push ${branch.ahead}`}
            aria-label={`Sync Changes, ${branch.behind} to pull, ${branch.ahead} to push`}
            disabled={disabled}
            onClick={() => void sync()}
          >
            <span className="scm__sync-down">{branch.behind}</span>
            <span className="scm__sync-up">{branch.ahead}</span>
          </button>
        ) : branch.head ? (
          <button type="button" className="scm__sync scm__sync--publish" title="Publish Branch" disabled={disabled} onClick={() => void push()}>
            Publish
          </button>
        ) : null}
      </div>

      <AccountLine />

      {status.operation ? (
        <div className="scm__banner scm__banner--warn scm__operation">
          <span>
            A {status.operation} is in progress.{' '}
            {groups.conflicts.length > 0 ? 'Resolve the conflicts and stage the files, then continue.' : 'No conflicts are left: continue to finish it.'}
          </span>
          <span className="scm__operation-actions">
            <button type="button" className="btn btn--small" disabled={disabled || groups.conflicts.length > 0} onClick={() => void continueOperation()}>
              Continue
            </button>
            <button type="button" className="btn btn--small" disabled={disabled} onClick={() => void abortOperation()}>
              Abort
            </button>
          </span>
        </div>
      ) : null}

      <div className="scm__commit">
        <textarea
          ref={box}
          className="input scm__message"
          placeholder="Message (⌘↵ to commit)"
          title={`Commit on ${branch.head ?? 'a detached HEAD'}`}
          value={message}
          rows={1}
          spellCheck
          onChange={(e) => useGitStore.setState({ message: e.target.value })}
          onKeyDown={onKey}
          aria-label="Commit message"
        />
        {total > 0 ? <WriteMessage /> : null}
        {amend ? (
          <div className="scm__amend-chip">
            Amending the last commit
            <button type="button" className="scm__chip-x" aria-label="Cancel amend" title="Cancel amend" onClick={() => useGitStore.setState({ amend: false })} />
          </div>
        ) : null}
        <div className="scm__commit-btn">
          <button
            type="button"
            className={`btn btn--primary scm__main scm__main--${main.icon}`}
            title={main.title}
            disabled={disabled || !main.enabled}
            onClick={main.run}
          >
            {busy ?? main.label}
          </button>
          <button
            type="button"
            className="btn btn--primary scm__main-more"
            title="More commit actions"
            aria-label="More commit actions"
            disabled={disabled}
            onClick={commitMenu}
          />
        </div>
      </div>

      {error ? (
        <div className="scm__banner scm__banner--error" role="alert">
          <pre>{error}</pre>
          <button type="button" className="scm__chip-x" aria-label="Dismiss" title="Dismiss" onClick={() => useGitStore.setState({ error: null })} />
        </div>
      ) : null}
      {remoteMessage && !error ? (
        <div className="scm__banner scm__banner--info">
          <pre>{remoteMessage}</pre>
          <button type="button" className="scm__chip-x" aria-label="Dismiss" title="Dismiss" onClick={() => useGitStore.setState({ remoteMessage: null })} />
        </div>
      ) : null}

      <div className="scm__lists">
        <Group id="conflicts" title="Merge Changes" entries={groups.conflicts} side="worktree" action="stage" disabled={disabled} collapsed={collapsed} onToggle={toggle} />
        <Group id="staged" title="Staged Changes" entries={groups.staged} side="index" action="unstage" disabled={disabled} collapsed={collapsed} onToggle={toggle} />
        <Group id="changes" title="Changes" entries={changes} side="worktree" action="stage" disabled={disabled} collapsed={collapsed} onToggle={toggle} discard />
        {total === 0 ? (
          <div className="scm__empty">
            <span className="scm__empty-icon" aria-hidden="true" />
            <strong>No changes</strong>
            <span className="muted">Your working tree is clean.</span>
          </div>
        ) : null}
        {status.truncated ? <p className="pad muted">Showing the first 10,000 changes.</p> : null}
      </div>
    </div>
  );
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="scm__empty scm__empty--page">
      <span className="scm__empty-icon scm__empty-icon--repo" aria-hidden="true" />
      <strong>{title}</strong>
      <span className="muted">{text}</span>
    </div>
  );
}

function Group(props: {
  id: string;
  title: string;
  entries: GitStatusEntry[];
  side: 'index' | 'worktree';
  action: 'stage' | 'unstage';
  disabled: boolean;
  collapsed: Record<string, boolean>;
  onToggle: (id: string) => void;
  /** Offer VS Code's Discard Changes (working-tree groups). */
  discard?: boolean;
}) {
  const { id, title, entries, side, action, disabled, collapsed, onToggle, discard = false } = props;
  const diff = useGitStore((s) => (s.diff?.repo === s.repo ? s.diff : null));
  if (entries.length === 0) return null;
  const isCollapsed = collapsed[id] === true;
  const apply = (list: GitStatusEntry[]): void => void (action === 'stage' ? stage(list) : unstage(list));
  const root = (): string | undefined => useGitStore.getState().status?.repoRoot;
  const show = (e: GitStatusEntry): void =>
    openDiff({ repo: useGitStore.getState().repo, path: e.path, origPath: e.origPath, staged: side === 'index', conflicted: e.kind === 'unmerged' });

  const rowMenu = (ev: MouseEvent, e: GitStatusEntry, letter: string): void => {
    ev.preventDefault();
    const r = root();
    const items: MenuItem[] = [
      { label: 'Open Changes', run: () => show(e) },
      { label: 'Open File', run: () => void (r && openFile(`${r}/${e.path}`)), disabled: letter === 'D' },
      { label: 'File History', run: () => r && openFileHistory(`${r}/${e.path}`), disabled: e.kind === 'untracked' },
      'separator',
      action === 'stage'
        ? { label: 'Stage Changes', run: () => apply([e]), disabled }
        : { label: 'Unstage Changes', run: () => apply([e]), disabled },
    ];
    if (discard) items.push({ label: 'Discard Changes', danger: true, run: () => void discardChanges([e]), disabled });
    items.push(
      'separator',
      {
        label: 'Reveal in Explorer',
        run: () => void (r && reveal(r, e.path)),
        disabled: letter === 'D',
      },
      { label: REVEAL_LABEL, run: () => r && revealInFinder(`${r}/${e.path}`), disabled: letter === 'D' },
      { label: 'Copy Path', run: () => r && copy(`${r}/${e.path}`) },
      { label: 'Copy Relative Path', run: () => copy(e.path) },
    );
    openContextMenu(ev.clientX, ev.clientY, items);
  };

  return (
    <section className={`scm__group ${isCollapsed ? 'is-collapsed' : ''}`}>
      <div
        className="scm__group-head"
        role="button"
        tabIndex={0}
        aria-expanded={!isCollapsed}
        onClick={() => onToggle(id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggle(id);
          }
        }}
      >
        <span className="tree-row__chevron" data-open={String(!isCollapsed)} aria-hidden="true" />
        <span className="scm__group-title">{title}</span>
        <span className="scm__group-actions" onClick={(e) => e.stopPropagation()}>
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
        </span>
        <span className="count">{entries.length}</span>
      </div>
      {isCollapsed
        ? null
        : entries.slice(0, MAX_ROWS_PER_GROUP).map((e) => {
            const slash = e.path.lastIndexOf('/');
            const name = e.path.slice(slash + 1);
            const dir = slash > 0 ? e.path.slice(0, slash) : '';
            const letter = statusLetter(e, side);
            const kind = letter === '!' ? 'conflict' : letter;
            const open = diff !== null && diff.path === e.path && diff.staged === (side === 'index');
            return (
              <div
                key={`${side}:${e.path}`}
                className={`search-row scm__row ${open ? 'is-open' : ''}`}
                title={`${e.origPath ? `${e.origPath} → ${e.path}` : e.path} • ${LETTER_TITLE[letter] ?? 'Changed'}`}
                onClick={() => {
                  const r = root();
                  if (e.kind === 'unmerged' && r) void openConflict(r, e.path);
                  else show(e);
                }}
                onContextMenu={(ev) => rowMenu(ev, e, letter)}
              >
                <span className="tree-row__icon" data-icon={fileIconKey(name, 'file', false)} aria-hidden="true" />
                <span className={`scm__name is-${kind} ${letter === 'D' ? 'is-deleted' : ''}`}>{name}</span>
                <span className="scm__dir">{dir}</span>
                <span className="scm__row-actions">
                  <button
                    type="button"
                    className="icon-btn scm__act scm__act--open"
                    title="Open File"
                    aria-label={`Open ${name}`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      const r = root();
                      if (r) void openFile(`${r}/${e.path}`);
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
                <span className={`scm__letter is-${kind}`} title={LETTER_TITLE[letter]}>
                  {letter}
                </span>
              </div>
            );
          })}
      {!isCollapsed && entries.length > MAX_ROWS_PER_GROUP ? (
        <p className="pad muted">{entries.length - MAX_ROWS_PER_GROUP} more not shown.</p>
      ) : null}
    </section>
  );
}

/** Shows the file in the Explorer: opens its folders, then selects it. */
async function reveal(root: string, rel: string): Promise<void> {
  setSidebar('explorer');
  const parts = rel.split('/');
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = `${dir}/${part}`;
    await expandDir(dir);
  }
  selectPath(`${root}/${rel}`);
}

function copy(text: string): void {
  void navigator.clipboard.writeText(text).then(
    () => notify('Copied to the clipboard'),
    () => notify('Could not copy to the clipboard', 'error'),
  );
}
