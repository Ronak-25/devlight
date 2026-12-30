/** The rows or the columns of a sheet as shown: which ones, in which order, and where each starts. */
export class Axis {
  readonly count: number;
  /** All of them together, in pixels. */
  readonly length: number;

  constructor(
    /** The row (from 1) or column (from 0) at each place. */
    readonly at: Uint32Array,
    /** Where each place starts, and at last where the last one ends. */
    readonly start: Float64Array,
    /** In the file's order; a sorted sheet is not. */
    private readonly inOrder: boolean,
  ) {
    this.count = at.length;
    this.length = start[at.length] ?? 0;
  }

  size(i: number): number {
    return (this.start[i + 1] ?? 0) - (this.start[i] ?? 0);
  }

  /** The place under a pixel; the first or last one outside. */
  find(px: number): number {
    let low = 0;
    let high = this.count - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.start[mid]! <= px) low = mid;
      else high = mid - 1;
    }
    return Math.max(0, low);
  }

  /** The first place whose row or column is `n` or later (only in the file's order). */
  from(n: number): number {
    let low = 0;
    let high = this.count;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.at[mid]! < n) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /** Where a row or column is, or -1 when it is hidden. */
  place(n: number): number {
    if (!this.inOrder) return this.at.indexOf(n);
    const i = this.from(n);
    return this.at[i] === n ? i : -1;
  }

  /** The places a run of rows or columns takes, as [first, last]; null when none is shown. */
  span(from: number, to: number): [number, number] | null {
    if (from === to || !this.inOrder) {
      const i = this.place(from);
      return i < 0 ? null : [i, i];
    }
    const a = this.from(from);
    const b = this.from(to + 1) - 1;
    return b < a ? null : [a, b];
  }
}

/** `sizeOf`: pixels; 0 leaves a row or column out. */
export function axisOf(all: Iterable<number>, sizeOf: (n: number) => number, inOrder = true): Axis {
  const at: number[] = [];
  const start = [0];
  let end = 0;
  for (const n of all) {
    const size = sizeOf(n);
    if (size <= 0) continue;
    at.push(n);
    end += size;
    start.push(end);
  }
  return new Axis(Uint32Array.from(at), Float64Array.from(start), inOrder);
}

export function* upTo(first: number, last: number): Generator<number> {
  for (let n = first; n <= last; n++) yield n;
}
