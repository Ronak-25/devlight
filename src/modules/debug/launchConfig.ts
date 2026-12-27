/** What to debug: the open file, or an entry of the project's .vscode/launch.json. */
import type { DebugKind } from '../../types/ipc';
import { baseName, parentPath, relativeTo } from '../../utils/path';

export interface LaunchConfig {
  name: string;
  kind: DebugKind;
  request: 'launch' | 'attach';
  /** Passed to the debugger. */
  args: Record<string, unknown>;
}

const KINDS: Readonly<Record<string, DebugKind>> = {
  node: 'node', 'pwa-node': 'node', python: 'python', debugpy: 'python', lldb: 'lldb', 'lldb-dap': 'lldb', codelldb: 'lldb', cppdbg: 'lldb',
};
const PASSED: Readonly<Record<DebugKind, readonly string[]>> = {
  node: ['program', 'args', 'cwd', 'env', 'runtimeArgs', 'stopOnEntry', 'port'],
  python: ['program', 'module', 'args', 'cwd', 'env', 'justMyCode', 'stopOnEntry', 'connect'],
  lldb: ['program', 'args', 'cwd', 'env', 'stopOnEntry', 'pid'],
};

/** JSON with comments and commas at the end, as VS Code writes it. */
export function parseJsonc(text: string): unknown {
  const bare = text.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[^]*?\*\//g, (m) => (m.startsWith('"') ? m : ''));
  return JSON.parse(bare.replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, (m) => (m === ',' ? '' : m)));
}

export function readLaunchJson(text: string): LaunchConfig[] {
  let raw: unknown;
  try {
    raw = (parseJsonc(text) as { configurations?: unknown } | null)?.configurations;
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c: Record<string, unknown> | null): LaunchConfig[] => {
    const kind = KINDS[String(c?.['type'])];
    const request = c?.['request'];
    if (!c || !kind || typeof c['name'] !== 'string' || (request !== 'launch' && request !== 'attach')) return [];
    // Started through another program (npm, nodemon): that one is not followed.
    if (request === 'launch' && typeof c['program'] !== 'string' && typeof c['module'] !== 'string') return [];
    return [{ name: c['name'], kind, request, args: Object.fromEntries(PASSED[kind].flatMap((k) => (k in c ? [[k, c[k]]] : []))) }];
  });
}

/** VS Code's `${…}` words. Ones it asks the user for stay as they are. */
export function fillIn<T>(value: T, root: string, file: string | null): T {
  if (typeof value === 'string') {
    const f = file ?? '';
    const name = baseName(f);
    const words: Record<string, string> = {
      workspaceFolder: root,
      workspaceRoot: root,
      cwd: root,
      file: f,
      relativeFile: f && relativeTo(f, root),
      fileBasename: name,
      fileBasenameNoExtension: name.replace(/\.[^.]+$/, ''),
      fileDirname: f && parentPath(f),
      fileExtname: /\.[^.]+$/.exec(name)?.[0] ?? '',
    };
    return value.replace(/\$\{(\w+)\}/g, (all, k: string) => words[k] ?? all) as T;
  }
  if (Array.isArray(value)) return value.map((v: unknown) => fillIn(v, root, file)) as T;
  if (typeof value === 'object' && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillIn(v as unknown, root, file)])) as T;
  return value;
}

export function kindOf(language: string | undefined): DebugKind | null {
  if (language === 'python') return 'python';
  if (language === 'rust') return 'lldb';
  return ['javascript', 'jsx', 'typescript', 'tsx'].includes(language ?? '') ? 'node' : null;
}

/** Whose breakpoints a debugger is told about. */
export function isFor(kind: DebugKind, path: string): boolean {
  if (kind === 'node') return /\.[cm]?[jt]sx?$/.test(path);
  return kind === 'python' ? path.endsWith('.py') : /\.(?:rs|c|cc|cpp|cxx|h|hpp|m|mm|swift)$/.test(path);
}
