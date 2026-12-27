import type { ChangeSpec, Text } from '@codemirror/state';

/** A merge conflict in a file, by its marker lines (from 1). */
export interface MergeConflict {
  /** `<<<<<<<` */
  start: number;
  /** `|||||||`, when Git also wrote the common version. */
  base: number | null;
  /** `=======` */
  middle: number;
  /** `>>>>>>>` */
  end: number;
  /** What Git calls each side: "HEAD", a branch, a commit. */
  current: string;
  incoming: string;
}

export type ConflictChoice = 'current' | 'incoming' | 'both';

/** Every complete conflict, in order. Anything half written is left alone. */
export function findConflicts(doc: Text): MergeConflict[] {
  const out: MergeConflict[] = [];
  let open: { start: number; base: number | null; middle: number | null; current: string } | null = null;
  let n = 0;
  for (const line of doc.iterLines()) {
    n++;
    const c = line.charCodeAt(0);
    // `<`, `=`, `>` or `|`: nearly every line stops here.
    if (c !== 60 && c !== 61 && c !== 62 && c !== 124) continue;
    if (/^<{7}( |$)/.test(line)) open = { start: n, base: null, middle: null, current: line.slice(8).trim() };
    else if (!open) continue;
    else if (open.middle === null && open.base === null && /^\|{7}( |$)/.test(line)) open.base = n;
    else if (open.middle === null && line === '=======') open.middle = n;
    else if (open.middle !== null && /^>{7}( |$)/.test(line)) {
      out.push({ start: open.start, base: open.base, middle: open.middle, end: n, current: open.current, incoming: line.slice(8).trim() });
      open = null;
    }
  }
  return out;
}

/** The edit that settles a conflict: the lines kept, without the markers. */
export function resolveConflict(doc: Text, c: MergeConflict, choice: ConflictChoice): ChangeSpec {
  const lines = (from: number, to: number): string[] => {
    const out: string[] = [];
    for (let n = from; n <= to; n++) out.push(doc.line(n).text);
    return out;
  };
  const kept = [
    ...(choice === 'incoming' ? [] : lines(c.start + 1, (c.base ?? c.middle) - 1)),
    ...(choice === 'current' ? [] : lines(c.middle + 1, c.end - 1)),
  ];
  const from = doc.line(c.start).from;
  const to = doc.line(c.end).to;
  if (kept.length > 0) return { from, to, insert: kept.join('\n') };
  // Nothing is kept: its line goes too.
  if (to < doc.length) return { from, to: to + 1 };
  return { from: Math.max(0, from - 1), to };
}
