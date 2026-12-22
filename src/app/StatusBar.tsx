import { useWorkspaceStore } from '../stores/workspace';
import { useNotifyStore } from '../stores/notify';
import { EditorStatus } from '../modules/editor/EditorStatus';
import { useGitStore } from '../modules/git/gitStore';
import { openBranchPicker } from '../modules/git/gitActions';

export function StatusBar() {
  const workspace = useWorkspaceStore((s) => s.current);
  const notice = useNotifyStore((s) => s.current);
  const dismiss = useNotifyStore((s) => s.dismiss);
  const branch = useGitStore((s) => s.status?.branch ?? null);
  const gitBusy = useGitStore((s) => s.busy);

  return (
    <footer className="statusbar">
      <div className="statusbar__left">
        {branch ? (
          <button
            type="button"
            className="statusbar__item"
            title={`Branch ${branch.head ?? '(detached)'}${branch.upstream ? ` · ${branch.ahead} to push, ${branch.behind} to pull` : ''} — click to switch branch`}
            aria-label="Switch branch"
            onClick={openBranchPicker}
          >
            ⎇ {branch.head ?? branch.oid?.slice(0, 7) ?? '?'}
            {branch.upstream && (branch.ahead || branch.behind) ? ` ↑${branch.ahead} ↓${branch.behind}` : ''}
            {gitBusy ? ' …' : ''}
          </button>
        ) : null}
        {notice ? (
          <button
            type="button"
            className={`statusbar__notice ${notice.level === 'error' ? 'is-error' : ''}`}
            onClick={dismiss}
            title="Dismiss"
          >
            {notice.level === 'error' ? '⚠ ' : ''}
            {notice.text}
          </button>
        ) : (
          <span title={workspace?.root}>{workspace ? workspace.root : 'Ready'}</span>
        )}
      </div>
      <EditorStatus />
    </footer>
  );
}
