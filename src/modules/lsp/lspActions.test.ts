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
              result: { capabilities: { textDocumentSync: 2, hoverProvider: true, definitionProvider: true } },
            }),
          ),
        );
      }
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
import { _resetForTest, _sessionsForTest, handleLspExit, initLsp } from './lspActions';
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
