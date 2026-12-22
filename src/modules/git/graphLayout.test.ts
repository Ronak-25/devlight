import { describe, expect, it } from 'vitest';
import { groupRefs, layoutGraph, linksBelow, parseRefs } from './graphLayout';

const c = (hash: string, ...parents: string[]) => ({ hash, parents });

describe('layoutGraph', () => {
  it('keeps a straight history in one column', () => {
    const rows = layoutGraph([c('c', 'b'), c('b', 'a'), c('a')]);
    expect(rows.map((r) => r.col)).toEqual([0, 0, 0]);
    expect(rows[0]?.top).toEqual([]);
    expect(rows[1]?.top).toEqual([{ from: 0, to: 0, color: 0 }]);
    expect(rows[2]?.bottom).toEqual([]);
    expect(rows.every((r) => r.width === 1)).toBe(true);
  });

  it('opens a lane for a merged branch and closes it at the fork point', () => {
    // m merges s into main; s and b both come from a.
    const rows = layoutGraph([c('m', 'b', 's'), c('s', 'a'), c('b', 'a'), c('a')]);
    const [m, s, b, a] = rows;
    expect(m?.col).toBe(0);
    expect(m?.bottom).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 0, to: 1, color: 1 },
    ]);
    expect(s?.col).toBe(1);
    expect(b?.col).toBe(0);
    // Both lanes wait for a, which joins them.
    expect(a?.col).toBe(0);
    expect(a?.top).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 1, to: 0, color: 1 },
    ]);
    expect(a?.width).toBe(2);
  });

  it('gives a second branch tip its own column and colour', () => {
    const rows = layoutGraph([c('x', 'a'), c('y', 'a'), c('a')]);
    expect(rows[0]?.col).toBe(0);
    expect(rows[1]?.col).toBe(1);
    expect(rows[1]?.color).not.toBe(rows[0]?.color);
    expect(rows[2]?.top.map((e) => e.to)).toEqual([0, 0]);
  });

  it('reuses freed columns', () => {
    const rows = layoutGraph([c('x', 'a'), c('y', 'a'), c('a', 'r'), c('z', 'r'), c('r')]);
    expect(rows[3]?.col).toBe(1);
    expect(rows[4]?.col).toBe(0);
  });

  it('runs to the page bottom for parents that are not loaded yet', () => {
    const rows = layoutGraph([c('b', 'a')]);
    expect(rows[0]?.bottom).toEqual([{ from: 0, to: 0, color: 0 }]);
  });
});

describe('parseRefs', () => {
  it('labels branches, remotes and tags, current first', () => {
    expect(
      parseRefs(['refs/remotes/origin/main', 'HEAD -> refs/heads/feature/x', 'tag: refs/tags/v1.0', 'refs/remotes/origin/HEAD', 'refs/stash']),
    ).toEqual([
      { name: 'feature/x', kind: 'branch', current: true },
      { name: 'origin/main', kind: 'remote', current: false },
      { name: 'v1.0', kind: 'tag', current: false },
      { name: 'stash', kind: 'other', current: false },
    ]);
  });

  it('shows a detached HEAD', () => {
    expect(parseRefs(['HEAD'])).toEqual([{ name: 'HEAD', kind: 'head', current: true }]);
  });
});

describe('linksBelow', () => {
  it('follows a lane into the column where it lands in the next row', () => {
    // m merges s; s's lane (1) lands on a's dot (0) two rows down.
    const rows = layoutGraph([c('m', 'b', 's'), c('s', 'a'), c('b', 'a'), c('a')]);
    expect(linksBelow(rows, 0)).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 0, to: 1, color: 1 },
    ]);
    expect(linksBelow(rows, 2)).toEqual([
      { from: 0, to: 0, color: 0 },
      { from: 1, to: 0, color: 1 },
    ]);
    expect(linksBelow(rows, 3)).toEqual([]);
  });
});

describe('groupRefs', () => {
  it('joins a remote branch into the local label of the same name', () => {
    const groups = groupRefs(
      parseRefs(['HEAD -> refs/heads/main', 'refs/remotes/origin/main', 'refs/remotes/upstream/dev', 'tag: refs/tags/v1']),
    );
    expect(groups).toEqual([
      { name: 'main', kind: 'branch', current: true, remotes: ['origin'] },
      { name: 'upstream/dev', kind: 'remote', current: false, remotes: [] },
      { name: 'v1', kind: 'tag', current: false, remotes: [] },
    ]);
  });
});
