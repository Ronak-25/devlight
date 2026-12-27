import { ChangeSet, Text } from '@codemirror/state';
import { beforeEach, describe, expect, it } from 'vitest';
import { moveBookmarks, nextBookmark, renameBookmarks, toggleBookmark, useBookmarks } from './bookmarks';
import { readTodo } from './todos';

const read = (preview: string): string | null => {
  const at = preview.search(/\b(TODO|FIXME|HACK|XXX)\b/);
  const t = readTodo({ path: '/p/a.ts', relPath: 'a.ts', line: 1, column: at, length: 4, preview, previewOffset: at });
  return t && `${t.tag}|${t.text}`;
};

describe('notes', () => {
  it.each([
    ['// TODO: load more', 'TODO|load more'],
    ['  /* FIXME - wrong total */', 'FIXME|wrong total'],
    ['# TODO(ronak): ask first', 'TODO|ronak: ask first'],
    ['<!-- XXX later -->', 'XXX|later'],
    ['{/* TODO: a11y */}', 'TODO|a11y'],
    ['// HACK', 'HACK|'],
  ])('%s', (line, out) => expect(read(line)).toBe(out));
});

describe('bookmarks', () => {
  beforeEach(() => useBookmarks.setState({ files: {} }));
  const lines = (p: string): number[] => (useBookmarks.getState().files[p] ?? []).map((b) => b.line);
  it('toggle, move with the text, and follow a renamed file', () => {
    toggleBookmark('/a', 3, ' c ');
    toggleBookmark('/a', 1);
    expect(useBookmarks.getState().files['/a']).toEqual([{ line: 1, text: '' }, { line: 3, text: 'c' }]);
    const before = Text.of(['a', 'b', 'c']);
    const ch = ChangeSet.of({ from: 2, insert: 'new\n' }, before.length);
    moveBookmarks('/a', ch, before, ch.apply(before));
    expect(lines('/a')).toEqual([1, 4]);
    renameBookmarks('/a', '/b');
    expect([lines('/a'), lines('/b')]).toEqual([[], [1, 4]]);
    toggleBookmark('/b', 1);
    toggleBookmark('/b', 4);
    expect(useBookmarks.getState().files).toEqual({});
  });
  it('goes round', () => {
    const b = (line: number): { line: number; text: string } => ({ line, text: '' });
    const files = { '/b': [b(2)], '/a': [b(1), b(9)] };
    expect(nextBookmark(files, { path: '/a', line: 1 })).toEqual({ path: '/a', line: 9 });
    expect(nextBookmark(files, { path: '/a', line: 9 })).toEqual({ path: '/b', line: 2 });
    expect(nextBookmark(files, { path: '/b', line: 2 })).toEqual({ path: '/a', line: 1 });
    expect(nextBookmark({}, null)).toBeNull();
  });
});
