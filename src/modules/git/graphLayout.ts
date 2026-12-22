/**
 * Lane layout for the Git Graph: assigns each commit a column and the line segments drawn in its
 * row. Commits must come children-first (git log --date-order). Pure and linear in commits × lanes.
 */

export interface GraphCommit {
  hash: string;
  parents: readonly string[];
}

/** A line in one half of a row: from a column at the top edge to one at the bottom edge. */
export interface GraphEdge {
  from: number;
  to: number;
  color: number;
}

export interface GraphRow {
  /** Column of the commit's dot. */
  col: number;
  color: number;
  /** Row top → dot height. */
  top: GraphEdge[];
  /** Dot height → row bottom. */
  bottom: GraphEdge[];
  /** Columns in use in this row. */
  width: number;
}

/** Distinct lane colours (CSS reads `--graph-N`), the Git Graph extension's twelve. */
export const GRAPH_COLORS = 12;

function freeSlot(lanes: (string | null)[]): number {
  const i = lanes.indexOf(null);
  return i < 0 ? lanes.length : i;
}

export function layoutGraph(commits: readonly GraphCommit[]): GraphRow[] {
  const lanes: (string | null)[] = [];
  const colors: number[] = [];
  let nextColor = 0;
  const rows: GraphRow[] = [];

  for (const c of commits) {
    // Lanes entering the row from above (a branch tip has none of its own).
    const before = lanes.slice();
    let col = lanes.indexOf(c.hash);
    if (col < 0) {
      col = freeSlot(lanes);
      lanes[col] = c.hash;
      colors[col] = nextColor++ % GRAPH_COLORS;
    }
    const top: GraphEdge[] = [];
    before.forEach((h, i) => {
      if (h !== null) top.push({ from: i, to: h === c.hash ? col : i, color: colors[i] ?? 0 });
    });
    // Every lane waiting for this commit ends at its dot.
    lanes.forEach((h, i) => {
      if (h === c.hash) lanes[i] = null;
    });
    const color = colors[col] ?? 0;

    const bottom: GraphEdge[] = [];
    c.parents.forEach((p, k) => {
      let j: number;
      if (k === 0) {
        // The first parent continues this commit's lane, so a branch keeps its column; lanes that
        // wait for the same parent join where it is drawn.
        j = col;
        colors[col] = color;
        lanes[col] = p;
      } else {
        j = lanes.indexOf(p);
        if (j < 0) {
          j = freeSlot(lanes);
          colors[j] = nextColor++ % GRAPH_COLORS;
          lanes[j] = p;
        }
      }
      bottom.push({ from: col, to: j, color: k === 0 ? color : (colors[j] ?? 0) });
    });
    // Lanes that only pass through this row.
    lanes.forEach((h, i) => {
      if (h !== null && before[i] === h && i !== col) bottom.push({ from: i, to: i, color: colors[i] ?? 0 });
    });

    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop();
    rows.push({ col, color, top, bottom, width: Math.max(before.length, lanes.length, col + 1) });
  }
  return rows;
}

/** A line from one commit's dot height to the next row's, drawn as one smooth curve. */
export interface GraphLink {
  from: number;
  to: number;
  color: number;
}

/**
 * Lines leaving row `i` downwards: each bottom edge, followed through the next row's top edge to
 * the column where it arrives. Row `i` draws the first half of each, row `i + 1` the second, so
 * a lane changes column in one smooth curve from dot to dot (as in Git Graph) instead of two.
 */
export function linksBelow(rows: readonly GraphRow[], i: number): GraphLink[] {
  const next = rows[i + 1];
  return (rows[i]?.bottom ?? []).map((e) => ({
    from: e.from,
    to: next?.top.find((t) => t.from === e.to)?.to ?? e.to,
    color: e.color,
  }));
}

/** A branch label with the remotes that point at the same commit (`main | origin`). */
export interface RefGroup {
  name: string;
  kind: RefKind;
  current: boolean;
  /** Remote names (e.g. `origin`) whose branch of the same name is at this commit. */
  remotes: string[];
}

/** Joins each remote branch into the label of the local branch with the same name. */
export function groupRefs(labels: readonly RefLabel[]): RefGroup[] {
  const locals = new Map<string, RefGroup>();
  const out: RefGroup[] = [];
  for (const l of labels) {
    const g: RefGroup = { name: l.name, kind: l.kind, current: l.current, remotes: [] };
    if (l.kind === 'branch') locals.set(l.name, g);
    out.push(g);
  }
  return out.filter((g) => {
    if (g.kind !== 'remote') return true;
    const slash = g.name.indexOf('/');
    const local = slash > 0 ? locals.get(g.name.slice(slash + 1)) : undefined;
    if (!local) return true;
    local.remotes.push(g.name.slice(0, slash));
    return false;
  });
}

export type RefKind = 'branch' | 'remote' | 'tag' | 'head' | 'other';

export interface RefLabel {
  name: string;
  kind: RefKind;
  /** The checked-out branch (or a detached HEAD). */
  current: boolean;
}

/** Turns `git log --decorate=full` decorations into labels; the current branch comes first. */
export function parseRefs(refs: readonly string[]): RefLabel[] {
  const out: RefLabel[] = [];
  for (const raw of refs) {
    if (raw === 'HEAD') {
      out.push({ name: 'HEAD', kind: 'head', current: true });
      continue;
    }
    const current = raw.startsWith('HEAD -> ');
    const ref = current ? raw.slice('HEAD -> '.length) : raw.startsWith('tag: ') ? raw.slice('tag: '.length) : raw;
    let label: RefLabel;
    if (ref.startsWith('refs/heads/')) label = { name: ref.slice(11), kind: 'branch', current };
    else if (ref.startsWith('refs/remotes/')) label = { name: ref.slice(13), kind: 'remote', current: false };
    else if (ref.startsWith('refs/tags/')) label = { name: ref.slice(10), kind: 'tag', current: false };
    else label = { name: ref.replace(/^refs\//, ''), kind: 'other', current: false };
    // `origin/HEAD` only points at another remote branch.
    if (label.kind === 'remote' && label.name.endsWith('/HEAD')) continue;
    out.push(label);
  }
  return out.sort((a, b) => Number(b.current) - Number(a.current));
}
