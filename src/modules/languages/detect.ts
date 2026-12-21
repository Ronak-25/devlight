import { LANGUAGES, PLAINTEXT_ID } from './registry';

interface Index {
  filenames: Map<string, string>;
  extensions: Map<string, string>;
  interpreters: Map<string, string>;
  patterns: Array<[RegExp, string]>;
}

let index: Index | undefined;

function buildIndex(): Index {
  const idx: Index = { filenames: new Map(), extensions: new Map(), interpreters: new Map(), patterns: [] };
  for (const l of LANGUAGES) {
    for (const f of l.filenames ?? []) idx.filenames.set(f.toLowerCase(), l.id);
    for (const e of l.extensions ?? []) if (!idx.extensions.has(e)) idx.extensions.set(e, l.id);
    for (const i of l.interpreters ?? []) idx.interpreters.set(i, l.id);
    for (const p of l.filenamePatterns ?? []) idx.patterns.push([p, l.id]);
  }
  return idx;
}

/** Interpreter named by a shebang line: "#!/usr/bin/env -S python3 -u" → "python3". */
export function shebangInterpreter(firstLine: string): string | null {
  if (!firstLine.startsWith('#!')) return null;
  const parts = firstLine.slice(2).trim().split(/\s+/);
  let cmd = parts.shift() ?? '';
  if (cmd.endsWith('/env')) {
    cmd = parts.find((p) => !p.startsWith('-') && !p.includes('=')) ?? '';
  }
  const name = cmd.split('/').pop() ?? '';
  return name || null;
}

/**
 * Picks a language for a file: exact file name → name pattern → longest matching extension →
 * shebang → plain text. Pure and synchronous; no grammar is loaded here.
 */
export function detectLanguageId(fileName: string, firstLine = ''): string {
  index ??= buildIndex();
  const name = (fileName.split(/[\\/]/).pop() ?? fileName).toLowerCase();

  const byName = index.filenames.get(name);
  if (byName) return byName;
  for (const [re, id] of index.patterns) if (re.test(name)) return id;

  // Longest suffix first: "x.mongodb.js" tries ".mongodb.js" before ".js".
  for (let i = name.indexOf('.'); i !== -1; i = name.indexOf('.', i + 1)) {
    const id = index.extensions.get(name.slice(i));
    if (id) return id;
  }

  const interp = shebangInterpreter(firstLine);
  if (interp) {
    const id = index.interpreters.get(interp) ?? index.interpreters.get(interp.replace(/[\d.]+$/, ''));
    if (id) return id;
  }
  return PLAINTEXT_ID;
}
