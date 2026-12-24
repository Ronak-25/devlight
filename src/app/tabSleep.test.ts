import { EditorState } from '@codemirror/state';
import { vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, string>());
const calls = vi.hoisted(() => ({ hold: vi.fn(() => Promise.resolve(true)), release: vi.fn(), sleep: vi.fn(() => Promise.resolve(true)), files: {} as Record<string, string>, onSet: null as (() => void) | null }));
vi.mock('../services/kv', () => ({
  kv: {
    get: (k: string) => Promise.resolve(store.has(k) ? (JSON.parse(store.get(k)!) as unknown) : undefined),
    set: (k: string, v: unknown) => {
      // The backend's rule (commands/settings.rs): a path in a key is refused.
      if (!/^session\.[\w.-]+$/.test(k)) return Promise.reject(new Error(`invalid key ${k}`));
      store.set(k, JSON.stringify(v));
      calls.onSet?.();
      return Promise.resolve();
    },
  },
}));
vi.mock('../services/ipc', async (real) => ({ ...(await real<object>()), holdCalls: calls.hold, releaseCalls: calls.release }));
vi.mock('../services/workspace', () => ({ workspaceService: { sleep: calls.sleep } }));
vi.mock('../services/fs', () => ({
  fsService: {
    listDir: () => Promise.resolve([]),
    read: (path: string) =>
      path in calls.files
        ? Promise.resolve({ path, content: calls.files[path], readonly: false, large: false, lineEnding: 'lf', bom: false, mtimeMs: 1, size: 1 })
        : Promise.reject({ kind: 'NotFound', message: 'gone' }),
  },
}));

import { useDialogStore } from '../stores/dialog';
import { useLayoutStore } from '../stores/layout';
import { useUiStore } from '../stores/ui';
import { useWorkspaceStore } from '../stores/workspace';
import { useDbStore } from '../modules/database/dbStore';
import { loadEditor, openFile } from '../modules/editor/editorApi';
import { EMPTY_PANE, useEditorStore } from '../modules/editor/editorStore';
import { docs } from '../modules/editor/registry';
import { useExplorerStore } from '../modules/explorer/explorerStore';
import { useGitStore } from '../modules/git/gitStore';
import { previewScroll, showSource, usePreviewStore } from '../modules/markdown/previewActions';
import { useSearchStore } from '../modules/search/searchStore';
import { useTerminalStore } from '../modules/terminal/terminalStore';
import { keepsAwake, sleepIfIdle, wake } from './tabSleep';

const KEY = 'session.asleep.1';
const stores = [useDialogStore, useLayoutStore, useUiStore, useWorkspaceStore, useDbStore, useEditorStore, useExplorerStore, useGitStore, usePreviewStore, useSearchStore, useTerminalStore];
const initial = stores.map((s) => s.getState());

function reset(): void {
  stores.forEach((s, i) => (s.setState as (v: unknown, replace: true) => void)(initial[i], true));
  docs.clear();
  previewScroll.clear();
  useWorkspaceStore.setState({ current: { id: 1, root: '/p', name: 'p' } });
}

beforeEach(async () => {
  await loadEditor();
  reset();
  store.clear();
  calls.sleep.mockClear();
  calls.sleep.mockResolvedValue(true);
  calls.onSet = null;
  calls.files = { '/p/a.ts': 'one\ntwo\nthree', '/p/b.md': '# B', '/p/c.md': '# C' };
});

describe('what keeps a background tab loaded', () => {
  it('nothing, for a project that only shows files', async () => {
    await openFile('/p/a.ts', { focus: false });
    expect(await keepsAwake()).toBeNull();
  });

  it('unsaved text, even before its tab shows the dot', async () => {
    await openFile('/p/a.ts', { focus: false });
    const rec = docs.get('/p/a.ts')!;
    rec.latest = EditorState.create({ doc: 'changed' });
    expect(await keepsAwake()).toBe('unsaved files');
  });

  const cases: [string, () => void][] = [
    ['a file changed on disk', () => useEditorStore.setState({ meta: { x: { conflict: 'changed', dirty: false } as never } })],
    ['a terminal', () => useTerminalStore.setState({ tabs: [{ id: 1, title: 't' } as never] })],
    ['a question on screen', () => useDialogStore.setState({ current: { kind: 'choice', title: '', choices: [], resolve: () => undefined } })],
    ['a commit message', () => useGitStore.setState({ message: 'wip' })],
    ['a running Git command', () => useGitStore.setState({ busy: 'Pushing…' })],
    ['a search', () => useSearchStore.setState((s) => ({ options: { ...s.options, query: 'x' } }))],
    ['a database connection', () => useDbStore.setState({ connected: [1] })],
    ['a query that was typed', () => useDbStore.setState({ queries: { 1: 'select 1' } })],
    ['a folder still opening', () => useWorkspaceStore.setState({ busy: true })],
    ['no project at all', () => useWorkspaceStore.setState({ current: null })],
  ];
  it.each(cases)('%s', async (_, arrange) => {
    arrange();
    expect(await keepsAwake()).not.toBeNull();
    await sleepIfIdle();
    expect(calls.sleep).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it('Claude answering, a message being typed, and an open inline edit', async () => {
    const { useAiStore } = await import('../modules/ai/aiStore');
    useAiStore.setState({ running: 'chat-1' });
    expect(await keepsAwake()).toBe('a Claude chat');
    useAiStore.setState({ running: null, draft: 'half a question' });
    expect(await keepsAwake()).toBe('a Claude chat');
    useAiStore.setState({ draft: '' });
    const box = document.body.appendChild(document.createElement('div'));
    box.className = 'cm-ai-prompt';
    expect(await keepsAwake()).toBe('an inline edit');
    box.remove();
    expect(await keepsAwake()).toBeNull();
  });

  it('an API response, which is saved nowhere', async () => {
    const { useApiStore } = await import('../modules/api/apiStore');
    useUiStore.setState({ apiEnabled: true });
    expect(await keepsAwake()).toBeNull();
    useApiStore.setState({ tabs: [{ loading: false, response: {}, error: null } as never] });
    expect(await keepsAwake()).toBe('an API response');
    useApiStore.setState({ tabs: [] });
  });
});

describe('sleeping and waking', () => {
  async function arrange(): Promise<void> {
    await openFile('/p/a.ts', { focus: false });
    await openFile('/p/b.md', { focus: false });
    await openFile('/p/c.md', { focus: false });
    showSource('/p/c.md');
    const rec = docs.get('/p/a.ts')!;
    rec.states.set(0, rec.states.get(0)!.update({ selection: { anchor: 5, head: 7 } }).state);
    previewScroll.set('/p/b.md', 420);
    useEditorStore.setState((s) => ({ panes: [{ ...s.panes[0]!, active: '/p/b.md' }] }));
    useExplorerStore.setState({ root: '/p', expanded: { '/p/src/deep': true, '/p/src': true }, selected: '/p/a.ts' });
    useLayoutStore.getState().toggle('bottom');
    useLayoutStore.getState().showRight('claude');
    useUiStore.setState({ sidebar: 'git', bottom: 'resources' });
    usePreviewStore.setState({ outline: true });
  }

  it('comes back with files, cursor, previews, folders and panels as they were', async () => {
    await arrange();
    await sleepIfIdle();
    expect(calls.sleep).toHaveBeenCalledOnce();
    reset();
    useExplorerStore.setState({ root: '/p' });

    expect(await wake('/p')).toBe(true);
    expect(useEditorStore.getState().panes).toEqual([{ tabs: ['/p/a.ts', '/p/b.md', '/p/c.md'], active: '/p/b.md' }]);
    expect(docs.get('/p/a.ts')!.states.get(0)!.selection.main).toMatchObject({ anchor: 5, head: 7 });
    expect(usePreviewStore.getState().inline).toEqual({ '/p/b.md': true });
    expect(previewScroll.get('/p/b.md')).toBe(420);
    expect(usePreviewStore.getState().outline).toBe(true);
    expect(useExplorerStore.getState().expanded).toEqual({ '/p/src': true, '/p/src/deep': true });
    expect(useExplorerStore.getState().selected).toBe('/p/a.ts');
    expect(useLayoutStore.getState()).toMatchObject({ rightView: 'claude', visible: { bottom: true, right: true } });
    expect(useUiStore.getState()).toMatchObject({ sidebar: 'git', bottom: 'resources' });
    // Once only.
    expect(await wake('/p')).toBe(false);
  });

  it('comes back split, without files that are gone meanwhile', async () => {
    await openFile('/p/a.ts', { focus: false });
    useEditorStore.setState((s) => ({ panes: [...s.panes, EMPTY_PANE] }));
    await openFile('/p/a.ts', { focus: false, pane: 1 });
    await openFile('/p/b.md', { focus: false, pane: 1 });
    await sleepIfIdle();
    reset();
    delete calls.files['/p/b.md'];
    await wake('/p');
    expect(useEditorStore.getState().panes).toEqual([
      { tabs: ['/p/a.ts'], active: '/p/a.ts' },
      { tabs: ['/p/a.ts'], active: '/p/a.ts' },
    ]);
    expect(useEditorStore.getState().focused).toBe(1);
  });

  it('does not take over what another project left under the same id', async () => {
    await arrange();
    await sleepIfIdle();
    reset();
    useWorkspaceStore.setState({ current: { id: 1, root: '/q', name: 'q' } });
    expect(await wake('/q')).toBe(false);
    expect(useEditorStore.getState().panes[0]?.tabs).toEqual([]);
  });

  it('stays, with nothing left behind, when its tab came to the front meanwhile', async () => {
    calls.sleep.mockResolvedValue(false);
    await arrange();
    await sleepIfIdle();
    expect(store.get(KEY)).toBe('null');
    expect(useEditorStore.getState().panes[0]?.tabs).toHaveLength(3);
  });

  it('stays while the backend still owes it an answer', async () => {
    await arrange();
    calls.hold.mockResolvedValueOnce(false);
    await sleepIfIdle();
    expect(calls.sleep).not.toHaveBeenCalled();
    expect(calls.release).toHaveBeenCalled();
  });

  it('stays when something started while it was saving', async () => {
    await arrange();
    calls.onSet = () => useGitStore.setState({ busy: 'Committing…' });
    await sleepIfIdle();
    expect(calls.sleep).not.toHaveBeenCalled();
    expect(store.get(KEY)).toBe('null');
  });
});
