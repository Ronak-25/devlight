import type { Chunk } from '@codemirror/merge';
import type { Text } from '@codemirror/state';
import type { GitBlock } from '../../types/ipc';

/** The line (from 0) a position starts; past the end is one after the last line. */
const lineAt = (doc: Text, pos: number): number => (pos > doc.length ? doc.lines : doc.lineAt(pos).number - 1);

function linesOf(doc: Text, from: number, to: number): string[] {
  const out: string[] = [];
  for (let n = from + 1; n <= to; n++) out.push(doc.line(n).text);
  return out;
}

/** A chunk of the comparison as lines, the way Git stages them. */
export function blockOf(chunk: Pick<Chunk, 'fromA' | 'toA' | 'fromB' | 'toB'>, a: Text, b: Text): GitBlock {
  const oldFrom = lineAt(a, chunk.fromA);
  const oldTo = chunk.toA === chunk.fromA ? oldFrom : lineAt(a, chunk.toA);
  const newFrom = lineAt(b, chunk.fromB);
  const newTo = chunk.toB === chunk.fromB ? newFrom : lineAt(b, chunk.toB);
  return { oldFrom, oldTo, newFrom, newTo, oldLines: linesOf(a, oldFrom, oldTo), newLines: linesOf(b, newFrom, newTo) };
}
