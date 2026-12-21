import { EditorState } from '@codemirror/state';
import { indentFoldRange } from './indentFold';

describe('indentFoldRange', () => {
  const doc = 'def f():\n    a = 1\n\n    b = 2\nx = 3\n';
  const state = EditorState.create({ doc });

  it('folds the indented block below a line', () => {
    const r = indentFoldRange(state, 0);
    expect(r).not.toBeNull();
    expect(state.sliceDoc(r!.from, r!.to)).toBe('\n    a = 1\n\n    b = 2');
  });

  it('returns null for lines without a deeper block', () => {
    expect(indentFoldRange(state, state.doc.line(2).from)).toBeNull();
    expect(indentFoldRange(state, state.doc.line(5).from)).toBeNull();
  });
});
