import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forEachDiagnostic } from '@codemirror/lint';
import type { FileContent, LspResolution } from '../../types/ipc';

const files = new Map<string, string>();

vi.mock('../../services/fs', () => ({
  fsService: {
    read: vi.fn(
      async (path: string): Promise<FileContent> => ({
        path,
        content: files.get(path) ?? '',
        mtimeMs: 1,
        size: (files.get(path) ?? '').length,
        readonly: false,
        lineEnding: 'lf',
        bom: false,
      }),
    ),
    write: vi.fn(async ({ path, content }: { path: string; content: string }) => {
      files.set(path, content);
      return { exists: true, isDir: false, mtimeMs: 1, size: content.length };
    }),
  },
}));

interface FakeServer {
  instanceId: number;
  serverId: string;
  onMessage: (json: string) => void;
  received: Array<{ id?: number; method?: string; params?: unknown }>;
  /** When false, `initialize` gets no reply. */
  answerInit: boolean;
}
/** Answers of the server to other requests, and what else it can do. */
const answers = new Map<string, (params: never, s: FakeServer) => unknown>();
let extra: object = {};

const servers: FakeServer[] = [];
let resolution: (languageId: string) => LspResolution;
const docCounts = new Map<number, number>();
let nextInstance = 1;

vi.mock('../../services/lsp', () => ({
  lspService: {
    resolve: vi.fn(async (languageId: string) => resolution(languageId)),
    start: vi.fn(async (serverId: string, _root: string, onMessage: (json: string) => void) => {
      const s: FakeServer = { instanceId: nextInstance++, serverId, onMessage, received: [], answerInit: true };
      servers.push(s);
      return { instanceId: s.instanceId, alreadyRunning: false };
    }),
    send: vi.fn(async (instanceId: number, json: string) => {
      const s = servers.find((x) => x.instanceId === instanceId);
      if (!s) throw new Error('gone');
      const msg = JSON.parse(json) as { id?: number; method?: string; params?: unknown };
      s.received.push(msg);
      if (msg.method === 'initialize' && s.answerInit) {
        queueMicrotask(() =>
          s.onMessage(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { capabilities: { textDocumentSync: 2, hoverProvider: true, definitionProvider: true, ...extra } },
            }),
          ),
        );
      }
      const answer = msg.method && msg.id !== undefined ? answers.get(msg.method) : undefined;
      if (answer) queueMicrotask(async () => s.onMessage(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: await answer(msg.params as never, s) })));
      return null;
    }),
    docOpened: vi.fn(async (id: number) => {
      docCounts.set(id, (docCounts.get(id) ?? 0) + 1);
      return null;
    }),
    docClosed: vi.fn(async (id: number) => {
      docCounts.set(id, (docCounts.get(id) ?? 0) - 1);
      return null;
    }),
    stop: vi.fn(async () => null),
    status: vi.fn(async () => []),
    check: vi.fn(),
    prettier: vi.fn(async () => null),
  },
}));

import { closeTab, openFile, resetEditor } from '../editor/editorActions';
import { docs } from '../editor/registry';
import { lspService } from '../../services/lsp';
import { useDialogStore } from '../../stores/dialog';
import { useNotifyStore } from '../../stores/notify';
import { EditorView } from '@codemirror/view';
import { quickFix, renameSymbol, _resetForTest, _sessionsForTest, handleLspExit, initLsp } from './lspActions';
import { useLspStore } from './lspStore';

const available = (serverId: string): LspResolution => ({
  serverId,
  root: '/ws',
  available: true,
  reason: null,
  initializationOptions: null,
  configFile: '/cfg/language_servers.json',
});

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

const methods = (s: FakeServer | undefined) => s?.received.map((m) => m.method) ?? [];

beforeEach(() => {
  initLsp();
  files.set('/ws/a.ts', 'const a: string = 1;\n');
  files.set('/ws/b.ts', 'export const b = 2;\n');
  files.set('/ws/notes.txt', 'plain');
  files.set('/ws/x.py', 'x = 1\n');
  resolution = (languageId) => {
    if (languageId === 'typescript') return available('typescript');
    if (languageId === 'python')
      return { ...available('pyright'), available: false, reason: 'pyright-langserver: not found' };
    return { ...available('none'), serverId: null, root: null };
  };
});

afterEach(async () => {
  for (const path of [...docs.keys()]) await closeTab(0, path);
  resetEditor();
  _resetForTest();
  servers.length = 0;
  docCounts.clear();
  useLspStore.setState({ problems: {}, docServers: {}, progress: {} });
  useNotifyStore.setState({ current: null, popups: [] });
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('language-server sessions', () => {
  it('starts one server per (server, root), opens and closes documents', async () => {
    await openFile('/ws/a.ts', { focus: false });
    await openFile('/ws/b.ts', { focus: false });
    await settle();
    expect(lspService.start).toHaveBeenCalledTimes(1);
    const s = servers[0];
    expect(methods(s)).toEqual(['initialize', 'initialized', 'textDocument/didOpen', 'textDocument/didOpen']);
    expect(docCounts.get(s?.instanceId ?? 0)).toBe(2);
    expect(useLspStore.getState().docServers['/ws/a.ts']?.state).toBe('ready');

    await closeTab(0, '/ws/a.ts');
    await settle();
    expect(methods(s).at(-1)).toBe('textDocument/didClose');
    expect(docCounts.get(s?.instanceId ?? 0)).toBe(1);
    expect(useLspStore.getState().docServers['/ws/a.ts']).toBeUndefined();
  });

  it('does nothing for languages without a server and reports missing servers', async () => {
    await openFile('/ws/notes.txt', { focus: false });
    await openFile('/ws/x.py', { focus: false });
    await settle();
    expect(lspService.start).not.toHaveBeenCalled();
    expect(useLspStore.getState().docServers['/ws/notes.txt']).toBeUndefined();
    const py = useLspStore.getState().docServers['/ws/x.py'];
    expect(py?.state).toBe('missing');
    expect(py?.detail).toContain('language_servers.json');
  });

  it('shows published diagnostics in the editor and the problems list', async () => {
    await openFile('/ws/a.ts', { focus: false });
    await settle();
    servers[0]?.onMessage(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'textDocument/publishDiagnostics',
        params: {
          uri: 'file:///ws/a.ts',
          diagnostics: [
            { range: { start: { line: 0, character: 6 }, end: { line: 0, character: 7 } }, severity: 1, code: 2322, source: 'ts', message: 'Type mismatch' },
          ],
        },
      }),
    );
    const problems = useLspStore.getState().problems['lsp:typescript']?.['/ws/a.ts'];
    expect(problems?.[0]).toMatchObject({ severity: 'error', code: '2322', line: 0, character: 6 });
    const state = docs.get('/ws/a.ts')?.latest;
    const found: Array<[number, number, string]> = [];
    if (state) forEachDiagnostic(state, (d, from, to) => found.push([from, to, d.message]));
    expect(found).toEqual([[6, 7, 'Type mismatch']]);
  });

  it('restarts a crashed server and reopens its documents', async () => {
    await openFile('/ws/a.ts', { focus: false });
    await settle();
    vi.useFakeTimers();
    handleLspExit({ instanceId: servers[0]?.instanceId ?? 0, code: 1, expected: false, stderrTail: 'boom' });
    expect(useLspStore.getState().docServers['/ws/a.ts']?.state).toBe('starting');
    await vi.advanceTimersByTimeAsync(1100);
    vi.useRealTimers();
    await settle();
    expect(servers).toHaveLength(2);
    expect(methods(servers[1])).toContain('textDocument/didOpen');
    expect(useLspStore.getState().docServers['/ws/a.ts']?.state).toBe('ready');
  });

  it('reports a server that dies while starting, without restarting it', async () => {
    const start = vi.mocked(lspService.start);
    start.mockImplementationOnce(async (serverId, _root, onMessage) => {
      const s: FakeServer = { instanceId: nextInstance++, serverId, onMessage, received: [], answerInit: false };
      servers.push(s);
      setTimeout(() => handleLspExit({ instanceId: s.instanceId, code: 1, expected: false, stderrTail: 'WARNING: noise\njdtls requires at least Java 21\n' }), 5);
      return { instanceId: s.instanceId, alreadyRunning: false };
    });
    await openFile('/ws/a.ts', { focus: false });
    await new Promise((r) => setTimeout(r, 30));
    await settle();
    const st = useLspStore.getState().docServers['/ws/a.ts'];
    expect(st?.state).toBe('crashed');
    expect(st?.detail).toBe('jdtls requires at least Java 21');
    expect(servers).toHaveLength(1);
    expect(_sessionsForTest().size).toBe(0);
  });

  it('forgets the session after an idle shutdown and starts again on the next open', async () => {
    await openFile('/ws/a.ts', { focus: false });
    await settle();
    await closeTab(0, '/ws/a.ts');
    handleLspExit({ instanceId: servers[0]?.instanceId ?? 0, code: 0, expected: true, stderrTail: '' });
    expect(_sessionsForTest().size).toBe(0);
    await openFile('/ws/a.ts', { focus: false });
    await settle();
    expect(servers).toHaveLength(2);
  });
});

describe('rename and quick fix', () => {
  const edit = (path: string, from: number, to: number, newText: string) => ({
    [`file://${path}`]: [{ range: { start: { line: 0, character: from }, end: { line: 0, character: to } }, newText }],
  });
  const viewOf = (path: string, at: number): EditorView => {
    const view = new EditorView({ state: docs.get(path)!.latest, parent: document.body });
    view.dispatch({ selection: { anchor: at } });
    return view;
  };
  afterEach(() => {
    answers.clear();
    extra = {};
    useNotifyStore.setState({ current: null, popups: [] });
    document.body.replaceChildren();
  });

  it('asks for the new name and changes every file', async () => {
    extra = { renameProvider: { prepareProvider: true } };
    answers.set('textDocument/prepareRename', () => ({ start: { line: 0, character: 6 }, end: { line: 0, character: 7 } }));
    answers.set('textDocument/rename', (p: { newName: string }) => ({ changes: { ...edit('/ws/a.ts', 6, 7, p.newName), ...edit('/ws/b.ts', 13, 14, p.newName) } }));
    await openFile('/ws/a.ts', { focus: false });
    await settle();
    const going = renameSymbol(viewOf('/ws/a.ts', 6));
    await settle();
    const dialog = useDialogStore.getState().current;
    expect(dialog).toMatchObject({ kind: 'text', title: 'Rename a', initial: 'a' });
    dialog!.resolve('total');
    await going;
    expect(files.get('/ws/a.ts')).toBe('const total: string = 1;\n');
    expect(files.get('/ws/b.ts')).toBe('export const total = 2;\n');
    expect(useNotifyStore.getState().popups.map((p) => p.text)).toEqual(['Renamed a to total in 2 files']);
  });

  it('says so when there is nothing to rename', async () => {
    extra = { renameProvider: { prepareProvider: true } };
    answers.set('textDocument/prepareRename', () => null);
    await openFile('/ws/a.ts', { focus: false });
    await settle();
    await renameSymbol(viewOf('/ws/a.ts', 0));
    expect(useNotifyStore.getState().current?.text).toBe('There is no name to change here.');
  });

  it('runs a fix the server sends back as an edit, and takes no edit at another time', async () => {
    extra = { codeActionProvider: true };
    const replies: unknown[] = [];
    const ask = (s: FakeServer): void => s.onMessage(JSON.stringify({ jsonrpc: '2.0', id: 'e1', method: 'workspace/applyEdit', params: { edit: { changes: edit('/ws/a.ts', 9, 15, 'number') } } }));
    let sent: unknown;
    answers.set('textDocument/codeAction', (p) => {
      sent = p;
      return [
        { title: 'Extract', kind: 'refactor.extract', command: { title: 'x', command: 'x' } },
        { title: 'Use number', kind: 'quickfix', isPreferred: true, command: { title: 'fix', command: 'fix' } },
        { title: 'Not now', disabled: { reason: 'no' } },
      ];
    });
    answers.set('workspace/executeCommand', async (_p, s) => {
      ask(s);
      await settle();
      return null;
    });
    await openFile('/ws/a.ts', { focus: false });
    await settle();
    const s = servers[0]!;
    const problem = { range: { start: { line: 0, character: 6 }, end: { line: 0, character: 7 } }, message: 'no', severity: 1, data: { its: 'own' } };
    s.onMessage(JSON.stringify({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///ws/a.ts', diagnostics: [problem] } }));
    ask(s); // not asked for
    await settle();
    replies.push(s.received.find((m) => (m as { id?: unknown }).id === 'e1'));
    expect(replies[0]).toMatchObject({ result: { applied: false } });

    const { createRoot } = await import('react-dom/client');
    const { ContextMenuHost } = await import('../../components/ContextMenu');
    const { createElement } = await import('react');
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    root.render(createElement(ContextMenuHost));
    const view = viewOf('/ws/a.ts', 12);
    view.coordsAtPos = () => ({ left: 1, right: 1, top: 1, bottom: 1 });
    await quickFix(view);
    await settle();
    expect(sent).toMatchObject({ range: problem.range, context: { diagnostics: [problem] } });
    const items = [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')];
    expect(items.map((i) => i.textContent)).toEqual(['Use number', 'Extract']);
    items[0]!.click();
    await settle();
    await settle();
    expect(docs.get('/ws/a.ts')!.latest.doc.toString()).toBe('const a: number = 1;\n');
    root.unmount();
  });
});
