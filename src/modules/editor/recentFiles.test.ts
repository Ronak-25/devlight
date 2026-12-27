import type { QuickOpenItem } from '../../types/ipc';
import { withRecent } from './recentFiles';

const item = (relPath: string): QuickOpenItem => ({ path: `/w/${relPath}`, relPath, score: 1, positions: [] });
const found = ['a.ts', 'src/app.ts', 'src/app.tsx', 'src/map.ts'].map(item);
const names = (r: { items: QuickOpenItem[] }): string[] => r.items.map((i) => i.relPath);

describe('withRecent', () => {
  it('puts the recent files first, without the one in front', () => {
    const r = withRecent(found, ['/w/src/map.ts', '/w/src/app.ts', '/w/z.md'], '', '/w', '/w/src/map.ts');
    expect(names(r)).toEqual(['src/app.ts', 'z.md', 'a.ts', 'src/app.tsx', 'src/map.ts']);
    expect(r.recent).toBe(2);
  });
  it('keeps an exact name above a recent file', () => {
    const r = withRecent(found, ['/w/src/app.tsx', '/w/z.md'], 'app.ts', '/w', null);
    expect(names(r)).toEqual(['src/app.ts', 'src/app.tsx', 'a.ts', 'src/map.ts']);
  });
  it('marks what was typed in a recent file the search did not return', () => {
    const r = withRecent([], ['/w/src/Orders.ts'], 'ord', '/w', null);
    expect(r.items[0]?.positions).toEqual([4, 5, 6]);
  });
});
