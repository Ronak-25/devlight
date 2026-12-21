import { foldService } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

/** Upper bound on lines scanned per fold query, so folding never stalls on huge blocks. */
const MAX_SCAN_LINES = 5000;

function indentWidth(text: string, tabSize: number): number {
  let w = 0;
  for (const ch of text) {
    if (ch === ' ') w++;
    else if (ch === '\t') w += tabSize - (w % tabSize);
    else break;
  }
  return w;
}

/**
 * Language-independent folding: a line folds the following lines that are indented deeper.
 * Used for every file until a language grammar provides syntax-aware folding (Phase 3).
 */
export function indentFoldRange(state: EditorState, lineStart: number): { from: number; to: number } | null {
  const line = state.doc.lineAt(lineStart);
  if (!line.text.trim()) return null;
  const base = indentWidth(line.text, state.tabSize);
  let end = -1;
  const last = Math.min(state.doc.lines, line.number + MAX_SCAN_LINES);
  for (let n = line.number + 1; n <= last; n++) {
    const l = state.doc.line(n);
    if (!l.text.trim()) continue;
    if (indentWidth(l.text, state.tabSize) <= base) break;
    end = l.to;
  }
  return end > line.to ? { from: line.to, to: end } : null;
}

export const indentFolding = foldService.of((state, lineStart) => indentFoldRange(state, lineStart));
