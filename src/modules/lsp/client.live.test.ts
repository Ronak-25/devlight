// @vitest-environment node
/**
 * The real LspClient against real servers from .devtools/lsp (opt-in):
 *   DEVLITE_LSP_LIVE=1 npx vitest run src/modules/lsp/client.live.test.ts
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { LspClient } from './client';
import { offsetToPosition, pathToUri, type CompletionItem, type CompletionList, type Hover, type Location, type LocationLink } from './protocol';

const BIN = resolve(__dirname, '../../../.devtools/lsp/node_modules/.bin');
const enabled = process.env['DEVLITE_LSP_LIVE'] === '1' && existsSync(BIN);

function connect(command: string, args: string[], root: string) {
  const child = spawn(join(BIN, command), args, { cwd: root, stdio: ['pipe', 'pipe', 'ignore'] });
  const diagnostics = new Map<string, unknown[]>();
  const client = new LspClient(
    {
      send: (json) => {
        child.stdin.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
        return Promise.resolve(null);
      },
    },
    {
      onNotification: (method, params) => {
        if (method === 'textDocument/publishDiagnostics') {
          const p = params as { uri: string; diagnostics: unknown[] };
          diagnostics.set(p.uri, p.diagnostics);
        }
      },
    },
    root,
    null,
  );
  let buf = Buffer.alloc(0);
  child.stdout.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const len = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, end).toString())?.[1]);
      if (buf.length < end + 4 + len) return;
      client.receive(buf.subarray(end + 4, end + 4 + len).toString('utf8'));
      buf = buf.subarray(end + 4 + len);
    }
  });
  return { client, child, diagnostics };
}

async function waitFor<T>(fn: () => T | undefined, ms: number): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() > until) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe.skipIf(!enabled)('LspClient with real servers', () => {
  it('typescript-language-server: diagnostics follow incremental edits; completion, hover, definition', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'devlite-ts-')));
    dirs.push(root);
    writeFileSync(join(root, 'tsconfig.json'), '{ "compilerOptions": { "strict": true, "noEmit": true } }');
    writeFileSync(join(root, 'math.ts'), 'export function add(a: number, b: number): number {\n  return a + b;\n}\n');
    const file = join(root, 'main.ts');
    const text = "import { add } from './math';\nconst total: string = add(1, 2);\n";
    writeFileSync(file, text);
    const { client, child, diagnostics } = connect('typescript-language-server', ['--stdio'], root);
    try {
      await client.initialize();
      let state = EditorState.create({ doc: text });
      client.didOpen(file, 'typescript', state.doc);
      const uri = pathToUri(file);
      await waitFor(() => (diagnostics.get(uri)?.length ? true : undefined), 20_000);

      // Fix the error with a few keystroke-sized incremental edits: string → number.
      const at = text.indexOf('string');
      for (const spec of [{ from: at, to: at + 6, insert: '' }, { from: at, insert: 'num' }, { from: at + 3, insert: 'ber' }]) {
        const tr = state.update({ changes: spec });
        client.didChange(file, tr.changes, state.doc);
        state = tr.state;
      }
      expect(state.doc.toString()).toContain('const total: number');
      diagnostics.delete(uri);
      // Diagnostics are re-published after the batched didChange; the type error is gone (an
      // "unused variable" hint, severity 4, may remain).
      const after = (await waitFor(() => diagnostics.get(uri), 20_000)) as Array<{ severity?: number }>;
      expect(after.filter((d) => (d.severity ?? 1) === 1), JSON.stringify(after)).toEqual([]);

      const addAt = state.doc.toString().indexOf('add(1');
      const hover = await client.request<Hover>('textDocument/hover', { textDocument: { uri }, position: offsetToPosition(state.doc, addAt + 1) });
      expect(JSON.stringify(hover.contents)).toContain('add(a: number, b: number): number');
      const def = await client.request<Array<Location | LocationLink>>('textDocument/definition', { textDocument: { uri }, position: offsetToPosition(state.doc, addAt + 1) });
      const first = def[0];
      expect(first && ('targetUri' in first ? first.targetUri : first.uri)).toBe(pathToUri(join(root, 'math.ts')));

      const tr = state.update({ changes: { from: state.doc.length, insert: 'Math.' } });
      client.didChange(file, tr.changes, state.doc);
      state = tr.state;
      const comp = await client.request<CompletionList | CompletionItem[]>('textDocument/completion', {
        textDocument: { uri },
        position: offsetToPosition(state.doc, state.doc.length),
        context: { triggerKind: 2, triggerCharacter: '.' },
      });
      const items = Array.isArray(comp) ? comp : comp.items;
      expect(items.map((i) => i.label)).toContain('abs');
    } finally {
      child.kill();
    }
  }, 60_000);

  it('pyright-langserver: diagnostics and hover', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'devlite-py-')));
    dirs.push(root);
    const file = join(root, 'main.py');
    const text = 'def add(a: int, b: int) -> int:\n    return a + b\n\ntotal: str = add(1, 2)\n';
    writeFileSync(file, text);
    const { client, child, diagnostics } = connect('pyright-langserver', ['--stdio'], root);
    try {
      await client.initialize();
      const doc = EditorState.create({ doc: text }).doc;
      client.didOpen(file, 'python', doc);
      const uri = pathToUri(file);
      const diags = await waitFor(() => (diagnostics.get(uri)?.length ? diagnostics.get(uri) : undefined), 20_000);
      expect(JSON.stringify(diags)).toContain("int");
      const hover = await client.request<Hover>('textDocument/hover', { textDocument: { uri }, position: offsetToPosition(doc, text.lastIndexOf('add') + 1) });
      expect(JSON.stringify(hover.contents)).toContain('def add(');
    } finally {
      child.kill();
    }
  }, 60_000);
});
