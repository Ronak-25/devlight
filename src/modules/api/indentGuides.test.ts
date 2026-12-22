import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { indentGuides } from './indentGuides';

describe('indent guides', () => {
  it('draws guides in the body editor, carried across blank lines', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc: '{\n  "a": {\n\n    "b": 1\n  }\n}', extensions: [indentGuides] }),
    });
    const levels = [...parent.querySelectorAll<HTMLElement>('.cm-line')].map((l) => /\bg(\d+)\b/.exec(l.className)?.[1] ?? '0');
    expect(levels).toEqual(['0', '1', '1', '2', '1', '0']);
    view.destroy();
    parent.remove();
  });
});
