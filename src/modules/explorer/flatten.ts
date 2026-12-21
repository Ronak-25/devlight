import type { DirEntry } from '../../types/ipc';

export interface TreeRow {
  entry: DirEntry;
  depth: number;
  expanded: boolean;
}

/** Visible rows of the tree: loaded children of expanded directories, depth-first. */
export function flattenTree(
  root: string,
  children: Readonly<Record<string, readonly DirEntry[]>>,
  expanded: Readonly<Record<string, boolean>>,
): TreeRow[] {
  const out: TreeRow[] = [];
  const visit = (dir: string, depth: number): void => {
    const list = children[dir];
    if (!list) return;
    for (const entry of list) {
      const open = entry.kind === 'dir' && expanded[entry.path] === true;
      out.push({ entry, depth, expanded: open });
      if (open) visit(entry.path, depth + 1);
    }
  };
  visit(root, 0);
  return out;
}
