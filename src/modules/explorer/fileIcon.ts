/**
 * Which icon the file tree draws for an entry (presentation only: the CSS in _workbench.scss maps
 * each key to a glyph and a colour). Unknown names fall back to a plain file.
 */
export type FileIconKey =
  | 'folder'
  | 'folder-open'
  | 'ts'
  | 'react'
  | 'js'
  | 'json'
  | 'markdown'
  | 'style'
  | 'html'
  | 'python'
  | 'rust'
  | 'go'
  | 'java'
  | 'csharp'
  | 'c'
  | 'php'
  | 'ruby'
  | 'shell'
  | 'database'
  | 'config'
  | 'image'
  | 'lock'
  | 'env'
  | 'git'
  | 'docker'
  | 'text'
  | 'file';

const BY_NAME: Readonly<Record<string, FileIconKey>> = {
  dockerfile: 'docker',
  'docker-compose.yml': 'docker',
  'docker-compose.yaml': 'docker',
  '.gitignore': 'git',
  '.gitattributes': 'git',
  '.gitmodules': 'git',
  'package-lock.json': 'lock',
  'yarn.lock': 'lock',
  'pnpm-lock.yaml': 'lock',
  'cargo.lock': 'lock',
  'bun.lockb': 'lock',
  makefile: 'shell',
  license: 'text',
};

const BY_EXT: Readonly<Record<string, FileIconKey>> = {
  ts: 'ts',
  mts: 'ts',
  cts: 'ts',
  tsx: 'react',
  jsx: 'react',
  js: 'js',
  mjs: 'js',
  cjs: 'js',
  json: 'json',
  jsonc: 'json',
  md: 'markdown',
  mdx: 'markdown',
  css: 'style',
  scss: 'style',
  sass: 'style',
  less: 'style',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svelte: 'html',
  xml: 'html',
  py: 'python',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'java',
  cs: 'csharp',
  csx: 'csharp',
  c: 'c',
  h: 'c',
  cpp: 'c',
  cc: 'c',
  hpp: 'c',
  php: 'php',
  rb: 'ruby',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  ps1: 'shell',
  sql: 'database',
  sqlite: 'database',
  db: 'database',
  yml: 'config',
  yaml: 'config',
  toml: 'config',
  ini: 'config',
  conf: 'config',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  svg: 'image',
  webp: 'image',
  ico: 'image',
  lock: 'lock',
  txt: 'text',
  log: 'text',
  csv: 'text',
};

export function fileIconKey(name: string, kind: 'dir' | 'file' | string, expanded: boolean): FileIconKey {
  if (kind === 'dir') return expanded ? 'folder-open' : 'folder';
  const lower = name.toLowerCase();
  const named = BY_NAME[lower];
  if (named) return named;
  if (lower === '.env' || lower.startsWith('.env.')) return 'env';
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return 'file';
  return BY_EXT[lower.slice(dot + 1)] ?? 'file';
}
