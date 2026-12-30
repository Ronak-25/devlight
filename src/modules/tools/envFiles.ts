/** `.env` files beside each other: which names are set, empty or missing. Values are never kept. */
import { fsService } from '../../services/fs';
import { docText } from '../editor/editorApi';
import { baseName } from '../../utils/path';

export type EnvState = 'set' | 'empty' | 'missing';

/** Names in the order they are written; true if they have a value. */
export function envNames(text: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const line = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][\w.-]*)[ \t]*=[ \t]*("(?:\\.|[^"\\])*"|'[^']*'|`[^`]*`|[^\r\n]*)/gm;
  for (const m of text.matchAll(line)) {
    const raw = m[2]!.trim();
    const value = /^(["'`])[\s\S]*\1$/.test(raw) && raw.length > 1 ? raw.slice(1, -1) : raw.replace(/(^|\s)#.*$/, '').trim();
    out.set(m[1]!, value !== '');
  }
  return out;
}

export interface EnvFile {
  path: string;
  name: string;
  names: Map<string, boolean>;
}

export interface EnvRow {
  name: string;
  states: EnvState[];
}

/** One row per name; those that are missing somewhere come first. */
export function compareEnv(files: readonly EnvFile[]): EnvRow[] {
  const names = [...new Set(files.flatMap((f) => [...f.names.keys()]))];
  const rows = names.map((name) => ({
    name,
    states: files.map((f): EnvState => (!f.names.has(name) ? 'missing' : f.names.get(name) ? 'set' : 'empty')),
  }));
  const gap = (r: EnvRow): number => (r.states.includes('missing') ? 0 : 1);
  return rows.sort((a, b) => gap(a) - gap(b) || a.name.localeCompare(b.name));
}

/** The names at the end of the text, without values. */
export function withNames(text: string, names: readonly string[]): string {
  const body = text === '' || text.endsWith('\n') ? text : `${text}\n`;
  return `${body}${names.map((n) => `${n}=\n`).join('')}`;
}

const isEnv = (name: string): boolean => /^\.env(\.|$)|\.env$/.test(name) && !/\.(vault|enc|keys)$/.test(name);
/** Folders that hold projects of their own. */
const GROUPS = new Set(['apps', 'packages', 'services', 'libs']);
const MAX_FOLDERS = 60;
const MAX_BYTES = 512 * 1024;

/** Folders of the project (itself, those in it, and in `apps`, `packages` …) with `.env` files. */
export async function findEnvFolders(root: string): Promise<{ path: string; files: string[] }[]> {
  const list = (p: string) => fsService.listDir(p).catch(() => []);
  const top = await list(root);
  const usable = (e: { kind: string; name: string; isSymlink: boolean }): boolean => e.kind === 'dir' && !e.isSymlink && !e.name.startsWith('.') && e.name !== 'node_modules';
  const dirs = top.filter(usable);
  const inner = (await Promise.all(dirs.filter((d) => GROUPS.has(d.name)).map((d) => list(d.path)))).flat().filter(usable);
  const folders = [...dirs, ...inner].slice(0, MAX_FOLDERS);
  const lists = [top, ...(await Promise.all(folders.map((d) => list(d.path))))];
  return [root, ...folders.map((d) => d.path)]
    .map((path, i) => ({ path, files: lists[i]!.filter((e) => e.kind === 'file' && isEnv(e.name)).map((e) => e.path) }))
    .filter((f) => f.files.length > 0);
}

/** What is typed counts, saved or not. */
export async function readEnv(paths: readonly string[]): Promise<EnvFile[]> {
  const read = async (path: string): Promise<EnvFile | null> => {
    const text = docText(path) ?? (await fsService.read(path).then((f) => (f.size > MAX_BYTES ? null : f.content), () => null));
    return text === null ? null : { path, name: baseName(path), names: envNames(text) };
  };
  return (await Promise.all(paths.map(read))).filter((f): f is EnvFile => f !== null);
}
