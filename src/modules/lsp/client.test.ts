import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { LspClient, RequestError } from './client';
import type { RpcMessage } from './protocol';

function setup(syncKind = 2) {
  const sent: RpcMessage[] = [];
  const notifications: Array<[string, unknown]> = [];
  const client = new LspClient(
    {
      send: (json) => {
        sent.push(JSON.parse(json) as RpcMessage);
        return Promise.resolve(null);
      },
    },
    { onNotification: (m, p) => notifications.push([m, p]) },
    '/ws/app',
    { foo: 1 },
  );
  const reply = (id: number, result: unknown) => client.receive(JSON.stringify({ jsonrpc: '2.0', id, result }));
  const init = async () => {
    const p = client.initialize();
    await Promise.resolve();
    const req = sent.find((m) => m.method === 'initialize');
    reply(req?.id as number, { capabilities: { textDocumentSync: { change: syncKind, openClose: true, save: { includeText: false } } } });
    await p;
  };
  return { client, sent, notifications, reply, init };
}

describe('LspClient', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('performs the initialize handshake', async () => {
    const { client, sent, init } = setup();
    await init();
    const initReq = sent[0];
    expect(initReq?.method).toBe('initialize');
    const params = initReq?.params as { rootUri: string; initializationOptions: unknown };
    expect(params.rootUri).toBe('file:///ws/app');
    expect(params.initializationOptions).toEqual({ foo: 1 });
    expect(sent[1]?.method).toBe('initialized');
    expect(client.capabilities.textDocumentSync).toBeTruthy();
  });

  it('batches edits into one incremental didChange and flushes before requests', async () => {
    const { client, sent, init } = setup();
    await init();
    let state = EditorState.create({ doc: 'let a = 1;\n' });
    client.didOpen('/ws/app/a.ts', 'typescript', state.doc);
    for (const ch of ['x', 'y', 'z']) {
      const tr = state.update({ changes: { from: 4, insert: ch } });
      client.didChange('/ws/app/a.ts', tr.changes, state.doc);
      state = tr.state;
    }
    expect(sent.filter((m) => m.method === 'textDocument/didChange')).toHaveLength(0);
    void client.request('textDocument/hover', {}).catch(() => undefined);
    const changes = sent.filter((m) => m.method === 'textDocument/didChange');
    expect(changes).toHaveLength(1);
    const p = changes[0]?.params as { textDocument: { version: number }; contentChanges: Array<{ text: string }> };
    expect(p.textDocument.version).toBe(2);
    expect(p.contentChanges).toEqual([{ range: { start: { line: 0, character: 4 }, end: { line: 0, character: 4 } }, text: 'zyx' }]);
    // Order matters: the didChange went out before the request.
    const idxChange = sent.findIndex((m) => m.method === 'textDocument/didChange');
    const idxHover = sent.findIndex((m) => m.method === 'textDocument/hover');
    expect(idxChange).toBeLessThan(idxHover);
  });

  it('sends full text for full-sync servers and after a reload', async () => {
    const { client, sent, init } = setup(1);
    await init();
    let state = EditorState.create({ doc: 'abc' });
    client.didOpen('/f.py', 'python', state.doc);
    const tr = state.update({ changes: { from: 3, insert: 'd' } });
    client.didChange('/f.py', tr.changes, state.doc);
    state = tr.state;
    vi.advanceTimersByTime(100);
    const last = sent.at(-1)?.params as { contentChanges: Array<{ range?: unknown; text: string }> };
    expect(last.contentChanges).toEqual([{ text: 'abcd' }]);
    client.didReplace('/f.py', EditorState.create({ doc: 'zzz' }).doc);
    const replaced = sent.at(-1)?.params as { textDocument: { version: number }; contentChanges: Array<{ text: string }> };
    expect(replaced.contentChanges).toEqual([{ text: 'zzz' }]);
    expect(replaced.textDocument.version).toBe(3);
  });

  it('answers server requests', async () => {
    const { client, sent, init } = setup();
    await init();
    client.receive(JSON.stringify({ jsonrpc: '2.0', id: 'c1', method: 'workspace/configuration', params: { items: [{}, {}] } }));
    client.receive(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'workspace/applyEdit', params: {} }));
    client.receive(JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'custom/thing', params: {} }));
    await vi.runAllTimersAsync();
    expect(sent.find((m) => m.id === 'c1')?.result).toEqual([null, null]);
    expect((sent.find((m) => m.id === 7)?.result as { applied: boolean }).applied).toBe(false);
    expect(sent.find((m) => m.id === 8)?.error?.code).toBe(-32601);
  });

  it('routes notifications, times out and cancels', async () => {
    const { client, sent, notifications, init } = setup();
    await init();
    client.receive(JSON.stringify({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'x', diagnostics: [] } }));
    expect(notifications[0]?.[0]).toBe('textDocument/publishDiagnostics');

    const slow = client.request('textDocument/references', {}, { timeoutMs: 1000 });
    const expectation = expect(slow).rejects.toBeInstanceOf(RequestError);
    vi.advanceTimersByTime(1001);
    await expectation;
    expect(sent.at(-1)?.method).toBe('$/cancelRequest');

    const ac = new AbortController();
    const aborted = client.request('textDocument/completion', {}, { signal: ac.signal });
    ac.abort();
    await expect(aborted).rejects.toThrow('cancelled');

    const pending = client.request('textDocument/hover', {});
    client.dispose();
    await expect(pending).rejects.toThrow('stopped');
    await expect(client.request('x', {})).rejects.toThrow('stopped');
  });

  it('only sends didSave when the server asks for it, and didClose once', async () => {
    const { client, sent, init } = setup();
    await init();
    const doc = EditorState.create({ doc: 'x' }).doc;
    client.didOpen('/a.ts', 'typescript', doc);
    client.didSave('/a.ts');
    expect(sent.at(-1)?.method).toBe('textDocument/didSave');
    expect(sent.at(-1)?.params).toEqual({ textDocument: { uri: 'file:///a.ts' } });
    client.didClose('/a.ts');
    client.didClose('/a.ts');
    expect(sent.filter((m) => m.method === 'textDocument/didClose')).toHaveLength(1);
  });
});
