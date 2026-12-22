/** A top-level block marker: 0-based source line and its offset in the preview. */
export interface Marker {
  line: number;
  top: number;
}

/**
 * Preview scroll position for an editor whose top visible source line is `line` (fractional).
 * Interpolates between the surrounding block markers; markers must be sorted by line.
 */
export function previewOffset(markers: readonly Marker[], line: number, contentHeight: number, totalLines: number): number {
  if (markers.length === 0) return 0;
  let i = 0;
  while (i + 1 < markers.length && markers[i + 1]!.line <= line) i++;
  const a = markers[i]!;
  if (line < a.line) return (a.top * Math.max(0, line)) / Math.max(1, a.line);
  const b = markers[i + 1] ?? { line: totalLines, top: contentHeight };
  const span = b.line - a.line;
  const t = span > 0 ? Math.min(1, (line - a.line) / span) : 0;
  return a.top + t * (b.top - a.top);
}

/**
 * The source line (fractional, 0-based) at preview scroll offset `offset`: the inverse of
 * `previewOffset`, used to keep the place when switching from the preview to the source.
 */
export function lineAtOffset(markers: readonly Marker[], offset: number, contentHeight: number, totalLines: number): number {
  if (markers.length === 0) return 0;
  let i = 0;
  while (i + 1 < markers.length && markers[i + 1]!.top <= offset) i++;
  const a = markers[i]!;
  if (offset < a.top) return a.top > 0 ? (a.line * Math.max(0, offset)) / a.top : 0;
  const b = markers[i + 1] ?? { line: totalLines, top: contentHeight };
  const span = b.top - a.top;
  const t = span > 0 ? Math.min(1, (offset - a.top) / span) : 0;
  return a.line + t * (b.line - a.line);
}
