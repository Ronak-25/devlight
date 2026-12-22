import { EditorSelection, EditorState } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../services/ai', () => ({
  aiService: { cancel: vi.fn(async () => null), edit: vi.fn(), complete: vi.fn() },
  newRequestId: (kind: string) => `${kind}-1`,
}));

const { claudeEditor, suggestHere, testing } = await import('./editorAi');
const { inlineEdit, startEdit, patchEdit, ghost, setGhost } = testing;
const { aiService } = await import('../../services/ai');

const make = (doc: string, cursor = doc.length) => EditorState.create({ doc, selection: { anchor: cursor }, extensions: claudeEditor() });

describe('suggestHere', () => {
  it('suggests at the end of a line or before closing brackets', () => {
    expect(suggestHere(make('const a = '))).toBe(true);
    expect(suggestHere(make('call()', 5))).toBe(true);
    expect(suggestHere(make('foo(bar)', 2))).toBe(false);
  });

  it('never with a selection, several cursors or a read-only file', () => {
    expect(suggestHere(EditorState.create({ doc: 'abc', selection: { anchor: 0, head: 3 } }))).toBe(false);
    expect(
      suggestHere(
        EditorState.create({
          doc: 'a\nb',
          selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(3)]),
          extensions: EditorState.allowMultipleSelections.of(true),
        }),
      ),
    ).toBe(false);
    expect(suggestHere(EditorState.create({ doc: 'a', selection: { anchor: 1 }, extensions: EditorState.readOnly.of(true) }))).toBe(false);
  });
});

describe('ghost text', () => {
  it('keeps the rest of the suggestion while the user types it', () => {
    let s = make('let x = ');
    s = s.update({ effects: setGhost.of({ pos: 8, text: '42;' }) }).state;
    s = s.update({ changes: { from: 8, insert: '4' }, selection: { anchor: 9 } }).state;
    expect(s.field(ghost)).toEqual({ pos: 9, text: '2;' });
  });

  it('goes away on other typing or when the cursor moves', () => {
    let s = make('let x = ');
    s = s.update({ effects: setGhost.of({ pos: 8, text: '42;' }) }).state;
    expect(s.update({ changes: { from: 8, insert: '7' } }).state.field(ghost)).toBeNull();
    expect(s.update({ selection: { anchor: 2 } }).state.field(ghost)).toBeNull();
  });
});

describe('⌘K inline edit', () => {
  it('follows edits elsewhere in the file', () => {
    let s = make('aaa\nbbb\nccc');
    s = s.update({ effects: startEdit.of({ from: 4, to: 7 }) }).state;
    s = s.update({ changes: { from: 0, insert: 'XX' } }).state;
    expect(s.field(inlineEdit)).toMatchObject({ from: 6, to: 9, phase: 'prompt' });
  });

  it('is dropped (and Claude stopped) when the code being rewritten changes', () => {
    let s = make('aaa\nbbb\nccc');
    s = s.update({ effects: [startEdit.of({ from: 4, to: 7 }), patchEdit.of({ phase: 'working', id: 'edit-9' })] }).state;
    s = s.update({ changes: { from: 5, to: 6, insert: 'Z' } }).state;
    expect(s.field(inlineEdit)).toBeNull();
    expect(aiService.cancel).toHaveBeenCalledWith('edit-9');
  });
});
