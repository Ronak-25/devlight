import { baseName, parentPath, relativeTo } from '../../utils/path';
import type { ClaudeChange } from '../../types/ipc';
import { openFile } from '../editor/editorApi';
import { openDiff } from '../git/gitActions';
import { useGitStore } from '../git/gitStore';
import { keep, undo, useClaudeChanges } from './changes';
import { useCodeStore } from './codeStore';

const WHAT = (c: ClaudeChange): string => (c.deleted ? 'Deleted' : c.before === 'new' ? 'New' : c.before === 'none' ? 'No copy' : '');

/** Every file Claude Code changed, each to keep or undo; picking one shows its changes. */
export function ChangedFiles({ root }: { root: string }) {
  const list = useClaudeChanges((s) => s.list);
  const shown = useGitStore((s) => (s.diffShown && s.diff?.claude ? `${s.diff.repo}/${s.diff.path}` : null));
  const show = (c: ClaudeChange): void => {
    if (c.before === 'none') void openFile(c.path);
    else openDiff({ repo: root, path: relativeTo(c.path, root), origPath: null, staged: false, conflicted: false, claude: true });
  };
  return (
    <div className="code-panel">
      <div className="code-panel__bar">
        <button type="button" className="btn btn--small code-panel__back" onClick={() => useCodeStore.setState({ review: false })}>
          Back
        </button>
        <span className="code-panel__title">{list.length === 1 ? '1 file changed' : `${list.length} files changed`}</span>
        <button type="button" className="btn btn--small" disabled={list.length === 0} onClick={() => void keep(list)}>
          Keep All
        </button>
        <button type="button" className="btn btn--small" disabled={!list.some((c) => c.before !== 'none')} onClick={() => void undo(list)}>
          Undo All
        </button>
      </div>
      <div className="code-panel__list code-panel__files" role="list">
        {list.map((c) => {
          const rel = relativeTo(c.path, root);
          const dir = parentPath(rel);
          return (
            <div key={c.path} role="listitem" className={`code-panel__file ${shown === c.path ? 'is-shown' : ''}`}>
              <button type="button" className="code-panel__open" title={c.before === 'none' ? `${rel}: large, not text, or may hold passwords, so no copy was kept` : rel} onClick={() => show(c)}>
                <span className="code-panel__name">{baseName(rel)}</span>
                <span className="code-panel__dir">{dir === rel ? '' : dir}</span>
                {WHAT(c) ? <span className={`code-panel__what ${c.before === 'new' ? 'is-new' : ''}`}>{WHAT(c)}</span> : null}
              </button>
              <button type="button" className="code-panel__act" onClick={() => void keep([c])}>
                Keep
              </button>
              <button type="button" className="code-panel__act is-undo" disabled={c.before === 'none'} onClick={() => void undo([c])}>
                Undo
              </button>
            </div>
          );
        })}
        <p className="code-panel__hint">
          {list.length === 0 ? 'Nothing to review. Files Claude edits in chats opened here are listed until you keep or undo them.' : 'Click a file to see what changed.'} Files changed by commands Claude runs are in
          Source Control.
        </p>
      </div>
    </div>
  );
}
