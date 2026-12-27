import type { GitStatusEntry } from '../../types/ipc';
import { markFor, treeStatus } from './treeStatus';

const e = (path: string, kind: GitStatusEntry['kind'], index = '.', worktree = 'M'): GitStatusEntry => ({ path, kind, index, worktree, origPath: null, submodule: false });

describe('treeStatus', () => {
  const s = treeStatus(
    [
      { root: '/w/api', entries: [e('src/new.ts', 'untracked'), e('src/a/b.ts', 'ordinary'), e('docs/', 'untracked'), e('added.ts', 'ordinary', 'A', '.')] },
      { root: '/w/web', entries: [e('src/x.ts', 'ordinary'), e('src/y.ts', 'unmerged'), e('dist/z.js', 'ignored')] },
    ],
    '/w',
  );
  it('marks files, in every repository of the folder', () => {
    expect(markFor(s, '/w/api/src/new.ts', false)).toBe('new');
    expect(markFor(s, '/w/api/added.ts', false)).toBe('new');
    expect(markFor(s, '/w/api/src/a/b.ts', false)).toBe('changed');
    expect(markFor(s, '/w/web/src/y.ts', false)).toBe('conflict');
    expect(markFor(s, '/w/web/dist/z.js', false)).toBeUndefined();
  });
  it('marks the folders above them, by what matters most inside', () => {
    expect(markFor(s, '/w/api/src', true)).toBe('changed');
    expect(markFor(s, '/w/web/src', true)).toBe('conflict');
    expect(markFor(s, '/w/web', true)).toBe('conflict');
    expect(markFor(s, '/w/web/dist', true)).toBeUndefined();
    expect(s.folders.has('/w')).toBe(false);
  });
  it('marks everything in a new folder', () => {
    expect(markFor(s, '/w/api/docs', true)).toBe('new');
    expect(markFor(s, '/w/api/docs/a/b.md', false)).toBe('new');
    expect(markFor(s, '/w/api/docs2', true)).toBeUndefined();
  });
});
