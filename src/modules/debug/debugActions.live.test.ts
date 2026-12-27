/** The page's debugger against the real adapters: DevLite's own for Node, and lldb-dap (needs clang). */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

let child: ChildProcess | undefined;
const LLDB = (() => {
  try {
    return execFileSync('xcrun', ['-f', 'lldb-dap'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
})();
vi.mock('../../services/dev', () => ({
  debugService: {
    start: async (kind: string, onMessage: (m: string) => void) => {
      child = kind === 'node' ? spawn('node', ['-e', readFileSync('src-tauri/src/debug/node_adapter.js', 'utf8')]) : spawn(LLDB);
      let buf = Buffer.alloc(0);
      child.stdout!.on('data', (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          const i = buf.indexOf('\r\n\r\n');
          if (i < 0) return;
          const n = Number(/Content-Length: (\d+)/.exec(buf.toString('utf8', 0, i))![1]);
          if (buf.length < i + 4 + n) return;
          const m = buf.toString('utf8', i + 4, i + 4 + n);
          buf = buf.subarray(i + 4 + n);
          onMessage(m);
        }
      });
      return 1;
    },
    send: async (_: number, m: string) => void child?.stdin!.write(`Content-Length: ${Buffer.byteLength(m)}\r\n\r\n${m}`),
    stop: async () => void child?.kill(),
    build: async () => [],
  },
}));
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dl-dbg-')));
const opened: string[] = [];
vi.mock('../../services/fs', () => ({ fsService: { stat: async () => ({ exists: true }), read: () => Promise.reject(new Error('none')) } }));
vi.mock('../editor/editorActions', () => ({ openFile: async (p: string, o: { line: number }) => void opened.push(`${p}:${o.line}`), saveDoc: async () => true, updateDocPanes: () => undefined }));
vi.mock('../editor/runMarks', () => ({ setStopped: { of: () => null } }));

const { useWorkspaceStore } = await import('../../stores/workspace');
const { useEditorStore } = await import('../editor/editorStore');
const { useDebugStore } = await import('./debugStore');
const { loadBreakpoints, setFileBreakpoints } = await import('./breakpoints');
const a = await import('./debugActions');
useWorkspaceStore.setState({ current: { id: 1, root: dir, name: 'x' } as never });
await loadBreakpoints();
const until = (f: () => boolean): Promise<void> => vi.waitFor(() => expect(f(), JSON.stringify(useDebugStore.getState())).toBe(true), { timeout: 12_000, interval: 20 });
const st = () => useDebugStore.getState();
afterEach(() => child?.kill());

it('debugs a TypeScript file', async () => {
  const file = join(dir, 'a.ts');
  writeFileSync(file, 'function add(a: number, b: number) {\n  const sum = a + b;\n  return sum;\n}\nconst list = [1, 2, 3];\nconsole.log("total", add(list.length, 4));\n');
  useEditorStore.setState({ panes: [{ tabs: [file], active: file }], focused: 0, meta: { [file]: { languageId: 'typescript' } } as never });
  setFileBreakpoints(file, [{ line: 3 }]);
  await a.startOrContinue();
  await until(() => st().status === 'stopped' && st().scopes.length > 0);
  expect(st().frames[0]).toMatchObject({ name: 'add', path: file, line: 3 });
  expect(opened.at(-1)).toBe(`${file}:3`);
  expect((await a.variables(st().scopes[0]!.variablesReference)).find((v) => v.name === 'sum')?.value).toBe('7');
  expect((await a.evaluate('a * 10', 'watch')).value).toBe('30');
  await a.step('stepOut');
  await until(() => st().status === 'stopped' && st().frames.length > 0);
  expect(st().frames[0]!.line).toBe(6);
  await a.step('continue');
  await until(() => st().status === 'idle');
  expect(st().console.map((l) => l.text).join('')).toContain('total 7');
}, 30_000);

it.skipIf(!LLDB)('debugs a program made by clang', async () => {
  const src = join(dir, 'm.c');
  writeFileSync(src, '#include <stdio.h>\nint main(void) {\n  int n = 41;\n  n++;\n  printf("n=%d\\n", n);\n  return 0;\n}\n');
  execFileSync('cc', ['-g', '-O0', src, '-o', join(dir, 'm')]);
  setFileBreakpoints(src, [{ line: 5 }]);
  useDebugStore.setState({ configs: [{ name: 'M', kind: 'lldb', request: 'launch', args: { program: '${workspaceFolder}/m' } }], picked: 'M' });
  await a.startOrContinue();
  await until(() => (st().status === 'stopped' && st().scopes.length > 0) || st().status === 'idle');
  expect(st().console.map((l) => l.text).join('')).toBeTypeOf('string');
  expect(st().frames[0], JSON.stringify(st().console)).toMatchObject({ name: 'main', path: src, line: 5 });
  expect((await a.variables(st().scopes[0]!.variablesReference)).find((v) => v.name === 'n')?.value).toBe('42');
  await a.step('continue');
  await until(() => st().status === 'idle');
}, 60_000);
