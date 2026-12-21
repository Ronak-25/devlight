import { describe, expect, it } from 'vitest';
import { ChangeSet, EditorState, Text } from '@codemirror/state';
import {
  markupToText,
  offsetToPosition,
  pathToUri,
  positionToOffset,
  textEditsToChanges,
  toContentChanges,
  uriToPath,
  type TextDocumentContentChangeEvent,
} from './protocol';

/** Applies LSP incremental changes the way a server does. */
function applyLsp(text: string, changes: TextDocumentContentChangeEvent[]): string {
  let doc = Text.of(text.split('\n'));
  for (const c of changes) {
    if (!c.range) {
      doc = Text.of(c.text.split('\n'));
      continue;
    }
    const from = positionToOffset(doc, c.range.start);
    const to = positionToOffset(doc, c.range.end);
    doc = doc.replace(from, to, Text.of(c.text.split('\n')));
  }
  return doc.toString();
}

describe('uris', () => {
  it('round-trips paths with special characters', () => {
    for (const p of ['/Users/me/a b/c#d.ts', '/x/ünï/çødé.py', '/a/%41.txt', '/r/[x]/y?.go']) {
      expect(uriToPath(pathToUri(p))).toBe(p);
    }
    expect(pathToUri('/a b/c.ts')).toBe('file:///a%20b/c.ts');
    expect(uriToPath('file://localhost/etc/hosts')).toBe('/etc/hosts');
    expect(uriToPath('jdt://contents/rt.jar/java.lang/String.class')).toBeNull();
  });
});

describe('positions', () => {
  const doc = Text.of(['const a = 1;', 'é😀x', '']);
  it('converts both ways in UTF-16 units', () => {
    expect(offsetToPosition(doc, 0)).toEqual({ line: 0, character: 0 });
    const xOffset = doc.line(2).from + 3; // é (1) + 😀 (2)
    expect(offsetToPosition(doc, xOffset)).toEqual({ line: 1, character: 3 });
    expect(positionToOffset(doc, { line: 1, character: 3 })).toBe(xOffset);
  });
  it('clamps out-of-range positions', () => {
    expect(positionToOffset(doc, { line: 0, character: 999 })).toBe(doc.line(1).to);
    expect(positionToOffset(doc, { line: 99, character: 0 })).toBe(doc.length);
    expect(positionToOffset(doc, { line: -1, character: 5 })).toBe(0);
  });
});

describe('incremental sync', () => {
  it('reproduces composed multi-range edits', () => {
    const start = 'alpha\nbeta\ngamma\ndelta';
    let state = EditorState.create({ doc: start });
    const before = state.doc;
    let composed = ChangeSet.empty(before.length);
    const steps = [
      { from: 0, to: 5, insert: 'ALPHA' },
      [
        { from: 6, to: 6, insert: '>>' },
        { from: 17, to: 22, insert: 'Δ\nmore' },
      ],
      { from: 2, insert: '\n' },
    ];
    for (const spec of steps) {
      const tr = state.update({ changes: spec });
      composed = composed.compose(tr.changes);
      state = tr.state;
    }
    expect(applyLsp(start, toContentChanges(composed, before))).toBe(state.doc.toString());
  });
});

describe('text edits', () => {
  it('maps edits relative to the original document', () => {
    const doc = Text.of(['a  =1', 'b=2']);
    const changes = textEditsToChanges(doc, [
      { range: { start: { line: 1, character: 1 }, end: { line: 1, character: 2 } }, newText: ' = ' },
      { range: { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } }, newText: ' = ' },
    ]);
    const state = EditorState.create({ doc }).update({ changes }).state;
    expect(state.doc.toString()).toBe('a = 1\nb = 2');
  });
});

it('flattens hover markup', () => {
  expect(markupToText({ kind: 'markdown', value: '**x**' })).toBe('**x**');
  expect(markupToText([{ language: 'ts', value: 'let a: number' }, 'doc'])).toBe('```ts\nlet a: number\n```\n\ndoc');
  expect(markupToText(undefined)).toBe('');
});
