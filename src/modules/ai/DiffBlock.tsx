import { useMemo } from 'react';
import { diffLines, diffStats, foldUnchanged } from './text';

interface DiffBlockProps {
  before: string;
  after: string;
}

/** A change as a unified line diff, unchanged runs folded. */
export function DiffBlock({ before, after }: DiffBlockProps) {
  const lines = useMemo(() => diffLines(before, after), [before, after]);
  if (!lines) {
    return (
      <div className="ai-diff">
        <p className="ai-diff__note">This change is too large to show line by line. The new version:</p>
        <pre className="ai-diff__plain">{after}</pre>
      </div>
    );
  }
  const { added, removed } = diffStats(lines);
  return (
    <div className="ai-diff">
      <div className="ai-diff__stats">
        <span className="ai-diff__added">+{added}</span> <span className="ai-diff__removed">−{removed}</span>
      </div>
      <div className="ai-diff__lines" role="table" aria-label="Changes">
        {foldUnchanged(lines).map((row, i) =>
          row.kind === 'gap' ? (
            <div key={i} className="ai-diff__gap" role="row">
              ⋯ {row.count} unchanged {row.count === 1 ? 'line' : 'lines'}
            </div>
          ) : (
            <div key={i} className={`ai-diff__line is-${row.kind}`} role="row">
              <span className="ai-diff__sign" aria-hidden="true">
                {row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '}
              </span>
              <span className="ai-diff__text">{row.text || ' '}</span>
            </div>
          ),
        )}
      </div>
    </div>
  );
}
