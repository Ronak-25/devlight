import { useWorkspaceStore } from '../stores/workspace';
import { dismissNotice, useNotifyStore } from '../stores/notify';
import { openUpdateCard, useUpdateStore } from '../stores/update';
import { openContextMenu } from '../components/ContextMenu';
import { copyText } from '../utils/system';
import { EditorStatus } from '../modules/editor/EditorStatus';
import { openAccounts, useAccount } from '../modules/git/account';
import { useGitStore } from '../modules/git/gitStore';
import { openBranchPicker, sync } from '../modules/git/gitActions';

const many = (n: number, what: string): string => `${n} ${n === 1 ? 'commit' : 'commits'} ${what}`;

/** Sends and gets commits. Says how many wait on each side, and nothing when none do. */
function SyncButton({ ahead, behind, upstream, busy }: { ahead: number; behind: number; upstream: string; busy: string | null }) {
  const waits = [behind ? many(behind, 'to pull') : '', ahead ? many(ahead, 'to push') : ''].filter(Boolean).join(', ') || 'up to date';
  return (
    <button
      type="button"
      className={`statusbar__item statusbar__sync ${busy ? 'is-busy' : ''}`}
      title={busy ?? `${waits[0]!.toUpperCase()}${waits.slice(1)} with ${upstream}. Click to sync.`}
      aria-label={`Sync with ${upstream}, ${waits}`}
      disabled={busy !== null}
      onClick={() => void sync()}
    >
      {behind ? <span className="statusbar__count is-down">{behind}</span> : null}
      {ahead ? <span className="statusbar__count is-up">{ahead}</span> : null}
    </button>
  );
}

export function StatusBar() {
  const workspace = useWorkspaceStore((s) => s.current);
  const notice = useNotifyStore((s) => s.current);
  const branch = useGitStore((s) => s.status?.branch ?? null);
  const at = useGitStore((s) => s.repo);
  const repo = useGitStore((s) => (s.repos.length > 1 ? s.repos.find((r) => r.root === s.repo) : undefined));
  const update = useUpdateStore((s) => s.available);
  const gitBusy = useGitStore((s) => s.busy);
  const login = useAccount((s) => (s.repo === at ? (s.now?.login ?? null) : null));

  return (
    <footer className="statusbar">
      <div className="statusbar__left">
        {branch ? (
          <div className="statusbar__git" role="group" aria-label="Git">
            <button
              type="button"
              className="statusbar__item statusbar__branch"
              title={`${repo ? `${repo.name}: ` : ''}Branch ${branch.head ?? '(detached)'} — click to switch, right-click to copy its name`}
              aria-label="Switch branch"
              onClick={openBranchPicker}
              onContextMenu={(e) => {
                e.preventDefault();
                const { head } = branch;
                openContextMenu(e.clientX, e.clientY, [
                  { label: 'Copy Branch Name', disabled: !head, run: () => copyText(head ?? '', 'the branch name') },
                  { label: 'Switch Branch…', run: openBranchPicker },
                ]);
              }}
            >
              {repo ? <span className="statusbar__repo">{repo.name}</span> : null}
              <span className="statusbar__head">{branch.head ?? branch.oid?.slice(0, 7) ?? '?'}</span>
            </button>
            {branch.upstream ? <SyncButton ahead={branch.ahead} behind={branch.behind} upstream={branch.upstream} busy={gitBusy} /> : null}
            {login ? (
              <button type="button" className="statusbar__item statusbar__login" title={`Pushes to GitHub as ${login} — click to change`} aria-label={`GitHub account ${login}`} onClick={openAccounts}>
                {login}
              </button>
            ) : null}
          </div>
        ) : null}
        {notice ? (
          <button type="button" className="statusbar__notice" onClick={() => dismissNotice(notice.id)} title="Dismiss">
            {notice.text}
          </button>
        ) : branch ? null : (
          <span title={workspace?.root}>{workspace?.name ?? 'Ready'}</span>
        )}
      </div>
      <div className="statusbar__end">
        <EditorStatus />
        {update ? (
          <button
            type="button"
            className="statusbar__item statusbar__update"
            title={`DevLite ${update.latest} is available. You have ${update.current}.`}
            onClick={openUpdateCard}
          >
            Update to {update.latest}
          </button>
        ) : null}
      </div>
    </footer>
  );
}
