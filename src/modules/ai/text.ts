/** Text helpers for Claude: Markdown code blocks in replies, and line diffs for reviewing edits. */

export type Segment =
  | { kind: 'text'; text: string }
  | {
      kind: 'code';
      lang: string;
      code: string;
      /** The file the block belongs to, when the line before it names one. */
      path: string | null;
      /** False while the closing fence has not arrived yet (streaming). */
      closed: boolean;
    };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w#+.-]*)/;
// A line that is only a file path, such as `src/app.ts`, **src/app.ts**: or File: src/app.ts
const PATH_LINE = /^\s*(?:file:\s*)?(?:\*\*)?`?((?:[\w@.-]+[\\/])*[\w@.-]+\.[\w-]+)`?(?:\*\*)?:?\s*$/i;

/** Splits Markdown into text and fenced code blocks. */
export function splitMarkdown(md: string): Segment[] {
  const out: Segment[] = [];
  const lines = md.split('\n');
  let text: string[] = [];
  const flushText = (): void => {
    if (text.length > 0) out.push({ kind: 'text', text: text.join('\n') });
    text = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE.exec(lines[i] ?? '');
    if (!open) {
      text.push(lines[i] ?? '');
      continue;
    }
    const fence = open[1] ?? '```';
    const lang = open[2] ?? '';
    let prev = text.length - 1;
    while (prev >= 0 && (text[prev] ?? '').trim() === '') prev--;
    const named = prev >= 0 ? PATH_LINE.exec(text[prev] ?? '') : null;
    flushText();
    const code: string[] = [];
    let closed = false;
    for (i++; i < lines.length; i++) {
      const line = lines[i] ?? '';
      if (line.trimStart().startsWith(fence[0]!.repeat(fence.length)) && line.trim().replace(/[`~]/g, '') === '') {
        closed = true;
        break;
      }
      code.push(line);
    }
    out.push({ kind: 'code', lang, code: code.join('\n'), path: named?.[1] ?? null, closed });
  }
  flushText();
  return out;
}

export interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
}

/** Entries the diff may keep while it works: about 32 MB. */
const DIFF_BUDGET = 8_000_000;

function splitLines(s: string): string[] {
  if (s === '') return [];
  const lines = s.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** A line diff of `a` to `b`, or `null` when the change is too large to show line by line. */
export function diffLines(a: string, b: string): DiffLine[] | null {
  const A = splitLines(a);
  const B = splitLines(b);
  let pre = 0;
  while (pre < A.length && pre < B.length && A[pre] === B[pre]) pre++;
  let suf = 0;
  while (suf < A.length - pre && suf < B.length - pre && A[A.length - 1 - suf] === B[B.length - 1 - suf]) suf++;
  const mid = myers(A.slice(pre, A.length - suf), B.slice(pre, B.length - suf));
  if (!mid) return null;
  const same = (text: string): DiffLine => ({ kind: 'same', text });
  return [...A.slice(0, pre).map(same), ...mid, ...A.slice(A.length - suf).map(same)];
}

// Myers' O(ND) diff, keeping each round's furthest points to walk back the path.
function myers(a: string[], b: string[]): DiffLine[] | null {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  if (max === 0) return [];
  const size = 2 * max + 3;
  const limit = Math.max(1, Math.floor(DIFF_BUDGET / size));
  const off = max + 1;
  const v = new Int32Array(size);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    if (d > limit) return null;
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return walkBack(trace, a, b, off);
    }
  }
  return null;
}

function walkBack(trace: Int32Array[], a: string[], b: string[], off: number): DiffLine[] {
  const out: DiffLine[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = trace.length - 1; d >= 0; d--) {
    const v = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? k + 1 : k - 1;
    const prevX = v[off + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      out.push({ kind: 'same', text: a[x - 1]! });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) out.push({ kind: 'add', text: b[y - 1]! });
      else out.push({ kind: 'del', text: a[x - 1]! });
    }
    x = prevX;
    y = prevY;
  }
  return out.reverse();
}

export type DiffRow = DiffLine | { kind: 'gap'; count: number };

/** Diff lines with long unchanged runs folded, keeping `context` lines around each change. */
export function foldUnchanged(lines: DiffLine[], context = 3): DiffRow[] {
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.kind === 'same') return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) keep[j] = true;
  });
  const out: DiffRow[] = [];
  let gap = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (gap > 0) out.push({ kind: 'gap', count: gap });
      gap = 0;
      out.push(l);
    } else gap++;
  });
  if (gap > 0) out.push({ kind: 'gap', count: gap });
  return out;
}

/** Lines added and removed. */
export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === 'add') added++;
    else if (l.kind === 'del') removed++;
  }
  return { added, removed };
}

/** A short stable key for a project folder, for the chat's storage key (`ai.chat.<key>`). */
export function folderKey(root: string): string {
  // FNV-1a, 32-bit, twice with different seeds: collisions between one user's folders are
  // practically impossible, and the key stays within the storage key's character set.
  const hash = (seed: number): string => {
    let h = seed >>> 0;
    for (let i = 0; i < root.length; i++) {
      h ^= root.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(36);
  };
  return `${hash(0x811c9dc5)}-${hash(0x01234567)}`;
}
