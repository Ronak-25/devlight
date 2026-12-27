const disk = new Map<string, { content: string; mtimeMs: number }>();
const failOn = new Set<string>();
vi.mock('../../services/fs', () => ({
  fsService: {
    read: async (path: string) => {
      const f = disk.get(path);
      if (!f) throw { kind: 'NotFound', message: path };
      return { path, ...f, size: f.content.length, readonly: false, lineEnding: 'lf', bom: false };
    },
    write: async ({ path, content, expectedMtimeMs }: { path: string; content: string; expectedMtimeMs: number | null }) => {
      if (failOn.has(path)) throw { kind: 'Io', message: 'disk full' };
      const f = disk.get(path)!;
      if (expectedMtimeMs !== null && expectedMtimeMs !== f.mtimeMs) throw { kind: 'Conflict', message: path };
      disk.set(path, { content, mtimeMs: f.mtimeMs + 1 });
      return { exists: true, isDir: false, mtimeMs: f.mtimeMs + 1, size: content.length };
    },
    stat: async (path: string) => ({ exists: disk.has(path), isDir: false, mtimeMs: disk.get(path)?.mtimeMs ?? 0, size: 0 }),
  },
}));

import { useNotifyStore } from '../../stores/notify';
import { editDoc, openFile, resetEditor } from '../editor/editorActions';
import { docs } from '../editor/registry';
import { pathToUri, type TextEdit, type WorkspaceEdit } from './protocol';
import { applyWorkspaceEdit, editsByFile, reportEdit } from './workspaceEdit';

const at = (line: number, a: number, b: number, newText: string): TextEdit => ({ range: { start: { line, character: a }, end: { line, character: b } }, newText });
const A = '/w/a.txt';
const B = '/w/b.txt';
const C = '/w/c.txt';
const edit = (): WorkspaceEdit => ({
  changes: { [pathToUri(A)]: [at(0, 0, 3, 'plus'), at(1, 5, 8, 'plus')], [pathToUri(B)]: [at(0, 4, 7, 'plus')], [pathToUri(C)]: [at(0, 0, 3, 'plus')] },
});
const yes = { current: () => true };
const text = (p: string): string | undefined => disk.get(p)?.content;
const shown = (p: string): string | undefined => docs.get(p)?.latest.doc.toString();

describe('applyWorkspaceEdit', () => {
  beforeEach(() => {
    resetEditor();
    failOn.clear();
    useNotifyStore.setState({ popups: [], current: null });
    disk.set(A, { content: 'add one\ncall add\n', mtimeMs: 1 });
    disk.set(B, { content: 'use add\n', mtimeMs: 1 });
    disk.set(C, { content: 'add\n', mtimeMs: 1 });
  });

  it('changes open and closed files, saves what was saved, and takes it all back', async () => {
    await openFile(A);
    const done = await applyWorkspaceEdit(edit(), yes);
    expect(done).toHaveLength(3);
    expect(shown(A)).toBe('plus one\ncall plus\n');
    expect([text(A), text(B), text(C)]).toEqual(['plus one\ncall plus\n', 'use plus\n', 'plus\n']);
    reportEdit(done, 'Renamed add to plus');
    const [popup] = useNotifyStore.getState().popups;
    expect(popup?.text).toBe('Renamed add to plus in 3 files');
    popup!.actions[0]!.run();
    await vi.waitFor(() => expect(text(A)).toBe('add one\ncall add\n'));
    expect([text(B), text(C), shown(A)]).toEqual(['use add\n', 'add\n', 'add one\ncall add\n']);
  });
  it('leaves unsaved work unsaved', async () => {
    await openFile(B);
    editDoc(B, { from: 8, insert: 'mine' });
    await applyWorkspaceEdit(edit(), yes);
    expect(shown(B)).toBe('use plus\nmine');
    expect(text(B)).toBe('use add\n');
  });
  it('changes nothing when a file cannot be written', async () => {
    await openFile(A);
    failOn.add(C);
    await expect(applyWorkspaceEdit(edit(), yes)).rejects.toMatchObject({ message: 'disk full' });
    expect([text(A), text(B), text(C), shown(A)]).toEqual(['add one\ncall add\n', 'use add\n', 'add\n', 'add one\ncall add\n']);
  });
  it('changes nothing when an open file was typed in meanwhile', async () => {
    await openFile(A);
    await expect(applyWorkspaceEdit(edit(), { current: () => false })).rejects.toThrow('a.txt changed meanwhile');
    expect(text(B)).toBe('use add\n');
  });
  it('refuses edits that create or delete files', () => {
    expect(() => editsByFile({ documentChanges: [{ kind: 'create' }] })).toThrow('creates, renames or deletes');
  });
  it('does not undo a file changed since', async () => {
    const done = await applyWorkspaceEdit(edit(), yes);
    disk.set(B, { content: 'use plus twice\n', mtimeMs: 9 });
    reportEdit(done, 'Renamed');
    useNotifyStore.getState().popups[0]!.actions[0]!.run();
    await vi.waitFor(() => expect(useNotifyStore.getState().popups.at(-1)?.text).toBe('Not undone in b.txt: changed since.'));
    expect([text(A), text(B)]).toEqual(['add one\ncall add\n', 'use plus twice\n']);
  });
});
