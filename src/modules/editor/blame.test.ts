import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import type { GitLineAuthor } from '../../types/ipc';
import { blameMarks } from './gitMarks';

const who = (hash: string, time: number): GitLineAuthor => ({ hash, author: hash, time, summary: '', path: 'a', origPath: null });

describe('authors of all lines', () => {
  it('names a commit at the first line of each run, and nobody at new lines', () => {
    const doc = Text.of(['one', 'two', 'three', 'four', 'five']);
    const marks = blameMarks(doc, { authors: { commits: [who('a', 0), who('b', 10)], lines: [0, 0, -1, 1, 0] }, label: (w) => ({ text: w.author, title: '' }) });
    const seen: string[] = [];
    marks.between(0, doc.length, (from, _to, m) => {
      const mark = m as unknown as { text: string; start: boolean; fresh: number };
      seen.push(`${doc.lineAt(from).number}${mark.start ? `:${mark.text}` : ''}:${mark.fresh}`);
    });
    expect(seen).toEqual(['1:a:0', '2:0', '4:b:100', '5:a:0']);
  });

  it('stands a file that is shorter or longer than its authors', () => {
    const authors = { commits: [who('a', 0)], lines: [0, 0, 0] };
    const label = () => ({ text: '', title: '' });
    expect(blameMarks(Text.of(['x']), { authors, label }).size).toBe(1);
    expect(blameMarks(Text.of(['x', 'y', 'z', '']), { authors, label }).size).toBe(3);
  });
});
