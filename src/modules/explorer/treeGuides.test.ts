import { describe, expect, it } from 'vitest';
import { treeGuides } from './treeGuides';

describe('treeGuides', () => {
  it('marks last children and continuing ancestor lines', () => {
    // a/            0
    //   b/          1
    //     c.txt     2  (last in b; a still has d.txt below → column 0 passes through)
    //   d.txt       1  (last in a)
    // e.txt         0
    const g = treeGuides([{ depth: 0 }, { depth: 1 }, { depth: 2 }, { depth: 1 }, { depth: 0 }]);
    expect(g[1]).toEqual({ through: [], last: false });
    expect(g[2]).toEqual({ through: [0], last: true });
    expect(g[3]).toEqual({ through: [], last: true });
    expect(g[4]?.last).toBe(true);
  });

  it('ends an ancestor line after its last child subtree', () => {
    // a/ > b/ > c.txt, then f.txt at depth 0: nothing continues under a.
    const g = treeGuides([{ depth: 0 }, { depth: 1 }, { depth: 2 }, { depth: 0 }]);
    expect(g[2]).toEqual({ through: [], last: true });
    expect(g[1]?.last).toBe(true);
  });
});
