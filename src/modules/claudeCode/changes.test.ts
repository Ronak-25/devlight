import { Chunk } from '@codemirror/merge';
import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { withBlock } from './changes';

describe('keeping one change', () => {
  const cases: [string, string][] = [
    ['a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n'],
    ['a\nb', 'x\na\nb\nc'],
    ['', 'one\ntwo\n'],
    ['a\nb\nc', 'a'],
    ['a\n', 'a'],
  ];
  it.each(cases)('%j → %j', (a, b) => {
    // Keeping every block, the last first so that places stay right, leaves nothing to compare.
    const chunks = [...Chunk.build(Text.of(a.split('\n')), Text.of(b.split('\n')))];
    let old = a;
    for (const c of chunks.reverse()) old = withBlock(old, b, c);
    expect(old).toBe(b);
  });
  it('takes only the one', () => {
    const [a, b] = ['a\nb\nc\nd\ne', 'A\nb\nc\nd\nE'];
    const [first] = Chunk.build(Text.of(a.split('\n')), Text.of(b.split('\n')));
    expect(withBlock(a, b, first!)).toBe('A\nb\nc\nd\ne');
  });
});
