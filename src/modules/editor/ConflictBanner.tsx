import { closeTab, reloadDoc, saveDoc } from './editorActions';
import { useEditorStore, type Conflict } from './editorStore';

export function ConflictBanner({ path, conflict }: { path: string; conflict: Exclude<Conflict, 'none'> }) {
  const pane = useEditorStore((s) => s.panes.findIndex((p) => p.active === path));
  return (
    <div className="conflict-banner" role="alert">
      {conflict === 'changed' ? (
        <>
          <span>This file changed on disk and has unsaved changes here.</span>
          <button type="button" className="btn" onClick={() => void reloadDoc(path)}>
            Reload from Disk
          </button>
          <button type="button" className="btn btn--danger" onClick={() => void saveDoc(path, { force: true })}>
            Overwrite
          </button>
        </>
      ) : (
        <>
          <span>This file was deleted on disk.</span>
          <button type="button" className="btn" onClick={() => void saveDoc(path, { force: true })}>
            Save to Recreate
          </button>
          <button type="button" className="btn" onClick={() => pane >= 0 && void closeTab(pane, path)}>
            Close
          </button>
        </>
      )}
    </div>
  );
}
