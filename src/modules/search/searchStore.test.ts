import { mergeMatches } from './searchStore';
import type { SearchMatch } from '../../types/ipc';

const m = (path: string, line: number): SearchMatch => ({
  path,
  relPath: path.slice(1),
  line,
  column: 0,
  length: 1,
  preview: 'x',
  previewOffset: 0,
});

describe('mergeMatches', () => {
  it('groups consecutive matches per file across batches', () => {
    let files = mergeMatches([], [m('/a', 1), m('/a', 2), m('/b', 1)]);
    files = mergeMatches(files, [m('/b', 5), m('/c', 1)]);
    expect(files.map((f) => [f.path, f.matches.length])).toEqual([
      ['/a', 2],
      ['/b', 2],
      ['/c', 1],
    ]);
  });
  it('does not mutate the previous array', () => {
    const first = mergeMatches([], [m('/a', 1)]);
    const second = mergeMatches(first, [m('/a', 2)]);
    expect(first[0]?.matches).toHaveLength(1);
    expect(second[0]?.matches).toHaveLength(2);
  });
});
