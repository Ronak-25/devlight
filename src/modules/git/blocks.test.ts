import { Chunk } from '@codemirror/merge';
import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { blockOf } from './blocks';

const text = (s: string): Text => Text.of(s.split('\n'));

/** What the backend does with a block. */
function apply(a: string, b: string, which: number): string {
  const [ta, tb] = [text(a), text(b)];
  const blocks = Chunk.build(ta, tb).map((c) => blockOf(c, ta, tb));
  const k = blocks[which]!;
  const lines = a.split('\n');
  expect(lines.slice(k.oldFrom, k.oldTo)).toEqual(k.oldLines);
  expect(b.split('\n').slice(k.newFrom, k.newTo)).toEqual(k.newLines);
  return [...lines.slice(0, k.oldFrom), ...k.newLines, ...lines.slice(k.oldTo)].join('\n');
}

describe('blockOf', () => {
  it('takes one block at a time', () => {
    const a = '1\n2\n3\n4\n5\n6\n7\n8\n';
    const b = 'x\n2\n3\n4\n5\n6\n7\ny\n';
    expect(apply(a, b, 0)).toBe('x\n2\n3\n4\n5\n6\n7\n8\n');
    expect(apply(a, b, 1)).toBe('1\n2\n3\n4\n5\n6\n7\ny\n');
  });

  it.each([
    ['one\ntwo\n', 'one\ntwo\nthree\n'],
    ['one\ntwo', 'one\ntwo\nthree'],
    ['one\ntwo\n', 'one\ntwo'],
    ['one\ntwo\nthree\n', 'one\nthree\n'],
    ['one\ntwo\nthree', 'one\ntwo'],
    ['', 'one\n'],
    ['one\n', ''],
    ['b\n', 'a\nb\n'],
    ['a\n\n\nb', 'a\n\nb'],
  ])('gives the new file when all of it is one block: %j to %j', (a, b) => {
    const ta = text(a);
    const tb = text(b);
    expect(Chunk.build(ta, tb)).toHaveLength(1);
    expect(apply(a, b, 0)).toBe(b);
  });
});
