import { EditorView } from '@codemirror/view';
import { undo } from '@codemirror/commands';
import type { FileContent, FileStat } from '../../types/ipc';
import { IpcError } from '../../services/ipc';

const files = new Map<string, string>();
let mtime = 1000;

vi.mock('../../services/fs', () => ({
  fsService: {
    read: vi.fn(async (path: string): Promise<FileContent> => ({
      path,
      content: files.get(path) ?? '',
      mtimeMs: mtime,
      size: (files.get(path) ?? '').length,
      readonly: false,
      lineEnding: 'lf',
      bom: false,
    })),
    write: vi.fn(async (args: { path: string; content: string; expectedMtimeMs: number | null }): Promise<FileStat> => {
      if (args.expectedMtimeMs !== null && args.expectedMtimeMs !== mtime) {
        throw new IpcError({ kind: 'Conflict', message: 'changed' });
      }
      files.set(args.path, args.content);
      mtime += 1;
      return { exists: true, isDir: false, mtimeMs: mtime, size: args.content.length };
    }),
    stat: vi.fn(),
  },
}));

const choice = { next: 'discard' as string | null };
vi.mock('../../stores/dialog', () => ({ askChoice: vi.fn(async () => choice.next) }));

import { language } from '@codemirror/language';
import { closeTab, enableHighlighting, onViewTransactions, openFile, resetEditor, saveDoc, setDocLanguage, toggleSplit } from './editorActions';
import { docs, shown, views } from './registry';
import { useEditorStore } from './editorStore';

function mountView(pane: number, path: string): EditorView {
  const state = docs.get(path)?.states.get(pane);
  if (!state) throw new Error('no state');
  const view = new EditorView({
    state,
    parent: document.body,
    dispatchTransactions: (trs, v) => {
      v.update(trs);
      onViewTransactions(pane, v, trs);
    },
  });
  views.set(pane, view);
  shown.set(pane, path);
  return view;
}

afterEach(() => {
  for (const v of views.values()) v.destroy();
  views.clear();
  shown.clear();
  resetEditor();
  files.clear();
  mtime = 1000;
});

describe('editor documents', () => {
  it('releases all document state when the last tab closes', async () => {
    files.set('/ws/a.ts', 'hello');
    await openFile('/ws/a.ts');
    await toggleSplit(); // same doc in pane 1
    expect(docs.get('/ws/a.ts')?.states.size).toBe(2);

    await closeTab(0, '/ws/a.ts');
    expect(docs.has('/ws/a.ts')).toBe(true); // still open in the right pane...
    expect(useEditorStore.getState().panes).toHaveLength(1); // ...which became the only pane
    expect(docs.get('/ws/a.ts')?.states.has(0)).toBe(true);
    await closeTab(0, '/ws/a.ts');
    expect(docs.size).toBe(0);
    expect(useEditorStore.getState().meta).toEqual({});
    expect(useEditorStore.getState().panes).toHaveLength(1);
  });

  it('mirrors edits between split panes without duplicating undo history', async () => {
    files.set('/ws/a.ts', 'abc');
    await openFile('/ws/a.ts');
    await toggleSplit();
    const left = mountView(0, '/ws/a.ts');
    const right = mountView(1, '/ws/a.ts');

    left.dispatch({ changes: { from: 3, insert: 'd' } });
    expect(right.state.doc.toString()).toBe('abcd');

    // Undo in the right pane does nothing (the edit belongs to the left pane's history).
    expect(undo(right)).toBe(false);
    expect(undo(left)).toBe(true);
    expect(right.state.doc.toString()).toBe('abc');
  });

  it('saves with the expected mtime and flags conflicts', async () => {
    files.set('/ws/a.ts', 'one');
    await openFile('/ws/a.ts');
    const view = mountView(0, '/ws/a.ts');
    view.dispatch({ changes: { from: 0, to: 3, insert: 'two' } });

    expect(await saveDoc('/ws/a.ts')).toBe(true);
    expect(files.get('/ws/a.ts')).toBe('two');
    expect(useEditorStore.getState().meta['/ws/a.ts']?.dirty).toBe(false);

    mtime = 5000; // someone else wrote the file
    view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(await saveDoc('/ws/a.ts')).toBe(false);
    expect(useEditorStore.getState().meta['/ws/a.ts']?.conflict).toBe('changed');
    expect(await saveDoc('/ws/a.ts', { force: true })).toBe(true);
    expect(files.get('/ws/a.ts')).toBe('xtwo');
  });

  it('asks before closing a dirty tab and respects Cancel', async () => {
    files.set('/ws/a.ts', 'one');
    await openFile('/ws/a.ts');
    const view = mountView(0, '/ws/a.ts');
    view.dispatch({ changes: { from: 0, insert: '!' } });

    choice.next = 'cancel';
    expect(await closeTab(0, '/ws/a.ts')).toBe(false);
    expect(docs.has('/ws/a.ts')).toBe(true);

    choice.next = 'save';
    expect(await closeTab(0, '/ws/a.ts')).toBe(true);
    expect(files.get('/ws/a.ts')).toBe('!one');
    expect(docs.size).toBe(0);
  });

  async function until(cond: () => boolean): Promise<void> {
    for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(cond()).toBe(true);
  }
  const meta = (p: string) => useEditorStore.getState().meta[p];

  it('detects the language and loads its grammar after opening', async () => {
    files.set('/ws/main.py', 'def f():\n    return 1\n');
    await openFile('/ws/main.py');
    expect(meta('/ws/main.py')?.languageName).toBe('Python');
    await until(() => meta('/ws/main.py')?.highlighting === 'on');
    expect(docs.get('/ws/main.py')?.states.get(0)?.facet(language)?.name).toBe('python');
  });

  it('switches language on request and applies it to every pane', async () => {
    files.set('/ws/script', 'echo hi\n');
    await openFile('/ws/script');
    await toggleSplit();
    expect(meta('/ws/script')?.highlighting).toBe('none');
    await setDocLanguage('/ws/script', 'shell');
    expect(meta('/ws/script')?.languageId).toBe('shell');
    const rec = docs.get('/ws/script');
    expect(rec?.states.get(0)?.facet(language)?.name).toBe('shell');
    expect(rec?.states.get(1)?.facet(language)?.name).toBe('shell');
  });

  it('leaves highlighting off for large files until enabled', async () => {
    files.set('/ws/big.js', 'let x = 1;\n'.repeat(220_000)); // ~2.4 MB
    await openFile('/ws/big.js');
    expect(meta('/ws/big.js')?.large).toBe(true);
    expect(meta('/ws/big.js')?.highlighting).toBe('off');
    expect(docs.get('/ws/big.js')?.states.get(0)?.facet(language)).toBeNull();
    enableHighlighting('/ws/big.js');
    await until(() => meta('/ws/big.js')?.highlighting === 'on');
  });
});
