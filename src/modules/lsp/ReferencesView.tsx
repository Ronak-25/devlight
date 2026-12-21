import { useWorkspaceStore } from '../../stores/workspace';
import { relativeTo } from '../../utils/path';
import { revealProblem } from './lspActions';
import { useLspStore } from './lspStore';

export function ReferencesView() {
  const refs = useLspStore((s) => s.references);
  const root = useWorkspaceStore((s) => s.current?.root ?? '');
  if (!refs) return <p className="pad muted">Use Find References (⇧F12) on a symbol.</p>;
  return (
    <div className="tasks-view problems-view">
      <div className="tasks-view__bar">
        <strong>{refs.title}</strong>
        <span className="muted">{refs.items.length} result{refs.items.length === 1 ? '' : 's'}</span>
        <button type="button" className="btn btn--small" onClick={() => useLspStore.setState({ references: null })}>
          Clear
        </button>
      </div>
      {refs.items.map((r, i) => (
        <div key={i} className="search-row search-row--match problems-view__row" onClick={() => void revealProblem(r)} title={r.path}>
          <span className="muted problems-view__meta">
            {root ? relativeTo(r.path, root) : r.path}:{r.line + 1}
          </span>
          <span className="search-row__preview problems-view__message">{r.preview}</span>
        </div>
      ))}
    </div>
  );
}
