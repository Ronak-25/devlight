import { EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { findConflicts, resolveConflict, type ConflictChoice } from './conflicts';

const FILE = `a
<<<<<<< HEAD
mine 1
mine 2
=======
theirs
>>>>>>> feature/x
b
<<<<<<< HEAD
||||||| base
old
=======
new
>>>>>>> feature/x`;
const doc = Text.of(FILE.split('\n'));
const settle = (i: number, choice: ConflictChoice): string =>
  EditorState.create({ doc }).update({ changes: resolveConflict(doc, findConflicts(doc)[i]!, choice) }).state.doc.toString();

describe('merge conflicts', () => {
  it('finds complete conflicts with their names', () => {
    expect(findConflicts(doc)).toEqual([
      { start: 2, base: null, middle: 5, end: 7, current: 'HEAD', incoming: 'feature/x' },
      { start: 9, base: 10, middle: 12, end: 14, current: 'HEAD', incoming: 'feature/x' },
    ]);
  });

  it('keeps one side, the other, or both', () => {
    const rest = FILE.slice(FILE.indexOf('\nb\n'));
    expect(settle(0, 'current')).toBe(`a\nmine 1\nmine 2${rest}`);
    expect(settle(0, 'incoming')).toBe(`a\ntheirs${rest}`);
    expect(settle(0, 'both')).toBe(`a\nmine 1\nmine 2\ntheirs${rest}`);
  });

  it('never keeps the common version, and leaves no empty line for a side without lines', () => {
    const before = FILE.slice(0, FILE.lastIndexOf('\n<<<<<<<'));
    expect(settle(1, 'incoming')).toBe(`${before}\nnew`);
    expect(settle(1, 'current')).toBe(before);
  });

  it('ignores text that only looks like one', () => {
    for (const t of ['Title\n=======\ntext', '<<<<<<< HEAD\nx\n>>>>>>> y', '<<<<<<<<< a\n=======\n>>>>>>> b', '=======\n>>>>>>> b'])
      expect(findConflicts(Text.of(t.split('\n')))).toEqual([]);
  });
});
