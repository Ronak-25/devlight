import { flattenTree } from './flatten';
import type { DirEntry } from '../../types/ipc';

const dir = (path: string): DirEntry => ({ name: path.split('/').pop() ?? path, path, kind: 'dir', isSymlink: false });
const file = (path: string): DirEntry => ({ ...dir(path), kind: 'file' });

describe('flattenTree', () => {
  const children = {
    '/ws': [dir('/ws/src'), dir('/ws/docs'), file('/ws/a.md')],
    '/ws/src': [dir('/ws/src/app'), file('/ws/src/main.ts')],
    '/ws/src/app': [file('/ws/src/app/App.tsx')],
  };

  it('shows only expanded, loaded directories', () => {
    const rows = flattenTree('/ws', children, { '/ws/src': true });
    expect(rows.map((r) => [r.entry.path, r.depth])).toEqual([
      ['/ws/src', 0],
      ['/ws/src/app', 1],
      ['/ws/src/main.ts', 1],
      ['/ws/docs', 0],
      ['/ws/a.md', 0],
    ]);
  });

  it('expanded but unloaded directories contribute no children', () => {
    expect(flattenTree('/ws', children, { '/ws/docs': true })).toHaveLength(3);
  });

  it('handles nested expansion', () => {
    const rows = flattenTree('/ws', children, { '/ws/src': true, '/ws/src/app': true });
    expect(rows.find((r) => r.entry.name === 'App.tsx')?.depth).toBe(2);
  });
});
