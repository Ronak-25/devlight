/**
 * Tree connector lines for the Explorer (├ └ │), computed from the flattened rows in one backward
 * pass. Presentational only.
 */

export interface RowGuides {
  /** Indent levels (0 = top) whose vertical line passes through this row. */
  through: number[];
  /** The row is the last child of its folder: its own line ends at the row's middle (└). */
  last: boolean;
}

export function treeGuides(rows: ReadonlyArray<{ depth: number }>): RowGuides[] {
  const out: RowGuides[] = new Array(rows.length);
  // later[d]: a row at depth d comes further down before any shallower row.
  const later: boolean[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const d = rows[i]!.depth;
    const through: number[] = [];
    // Column k holds the line of a folder at depth k, joining its children at depth k + 1.
    for (let k = 0; k < d - 1; k++) if (later[k + 1]) through.push(k);
    out[i] = { through, last: !later[d] };
    later[d] = true;
    later.length = d + 1;
  }
  return out;
}
