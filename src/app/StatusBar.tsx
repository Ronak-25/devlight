import { useWorkspaceStore } from '../stores/workspace';
import { dismissNotice, useNotifyStore } from '../stores/notify';
import { openUpdateCard, useUpdateStore } from '../stores/update';
import { openContextMenu } from '../components/ContextMenu';
import { copyText } from '../utils/system';
import { EditorStatus } from '../modules/editor/EditorStatus';
import { useGitStore } from '../modules/git/gitStore';
import { openBranchPicker } from '../modules/git/gitActions';

export function StatusBar() {
  const workspace = useWorkspaceStore((s) => s.current);
  const notice = useNotifyStore((s) => s.current);
  const branch = useGitStore((s) => s.status?.branch ?? null);
  const repo = useGitStore((s) => (s.repos.length > 1 ? s.repos.find((r) => r.root === s.repo) : undefined));
  const update = useUpdateStore((s) => s.available);
  const gitBusy = useGitStore((s) => s.busy);

  return (
    <footer className="statusbar">
      <div className="statusbar__left">
        {branch ? (
          <button
            type="button"
            className="statusbar__item statusbar__branch"
            title={`${repo ? `${repo.name}: ` : ''}Branch ${branch.head ?? '(detached)'}${branch.upstream ? ` · ${branch.ahead} to push, ${branch.behind} to pull` : ''} — click to switch, right-click to copy its name`}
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
            {repo ? <span className="statusbar__repo">{repo.name}: </span> : null}
            {branch.head ?? branch.oid?.slice(0, 7) ?? '?'}
            {branch.upstream && (branch.ahead || branch.behind) ? ` ↑${branch.ahead} ↓${branch.behind}` : ''}
            {gitBusy ? ' …' : ''}
          </button>
        ) : null}
        {notice ? (
          <button
            type="button"
            className="statusbar__notice"
            onClick={() => dismissNotice(notice.id)}
            title="Dismiss"
          >
            {notice.text}
          </button>
        ) : (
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
