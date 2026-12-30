/**
 * Which icon the file tree draws for an entry (presentation only: _file-icons.scss maps each key to
 * an SVG). Unknown names fall back to a plain file.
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
  | 'file'
  | 'kotlin'
  | 'cpp'
  | 'c-header'
  | 'swift'
  | 'dart'
  | 'scala'
  | 'lua'
  | 'r'
  | 'vue'
  | 'svelte'
  | 'graphql'
  | 'notebook'
  | 'svg'
  | 'css'
  | 'xml'
  | 'yaml'
  | 'table'
  | 'readme'
  | 'license'
  | 'test'
  | 'npm'
  | 'ts-config'
  | 'pdf'
  | 'archive'
  | 'font'
  | 'audio'
  | 'video';

const BY_NAME: Readonly<Record<string, FileIconKey>> = {
  dockerfile: 'docker',
  'docker-compose.yml': 'docker',
  'docker-compose.yaml': 'docker',
  '.gitignore': 'git',
  '.gitattributes': 'git',
  '.gitmodules': 'git',
  'package.json': 'npm',
  '.npmrc': 'npm',
  '.nvmrc': 'npm',
  'package-lock.json': 'lock',
  'yarn.lock': 'lock',
  'pnpm-lock.yaml': 'lock',
  'cargo.lock': 'lock',
  'bun.lockb': 'lock',
  makefile: 'shell',
  license: 'license',
  'license.md': 'license',
  'license.txt': 'license',
  licence: 'license',
  copying: 'license',
  'readme.md': 'readme',
  'readme.txt': 'readme',
  'readme.rst': 'readme',
  '.editorconfig': 'config',
  '.prettierrc': 'config',
  '.eslintrc': 'config',
  '.babelrc': 'config',
  '.browserslistrc': 'config',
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
  css: 'css',
  scss: 'style',
  sass: 'style',
  less: 'style',
  html: 'html',
  htm: 'html',
  vue: 'vue',
  svelte: 'svelte',
  xml: 'xml',
  xsl: 'xml',
  plist: 'xml',
  py: 'python',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  cs: 'csharp',
  csx: 'csharp',
  c: 'c',
  h: 'c-header',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'c-header',
  hh: 'c-header',
  swift: 'swift',
  dart: 'dart',
  scala: 'scala',
  lua: 'lua',
  r: 'r',
  graphql: 'graphql',
  gql: 'graphql',
  ipynb: 'notebook',
  php: 'php',
  rb: 'ruby',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  ps1: 'shell',
  fish: 'shell',
  bat: 'shell',
  cmd: 'shell',
  sql: 'database',
  sqlite: 'database',
  db: 'database',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'config',
  ini: 'config',
  conf: 'config',
  cfg: 'config',
  properties: 'config',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  svg: 'svg',
  bmp: 'image',
  avif: 'image',
  webp: 'image',
  ico: 'image',
  lock: 'lock',
  txt: 'text',
  log: 'text',
  csv: 'table',
  tsv: 'table',
  xlsx: 'table',
  xlsm: 'table',
  xltx: 'table',
  xltm: 'table',
  xlsb: 'table',
  xls: 'table',
  pdf: 'pdf',
  zip: 'archive',
  tar: 'archive',
  gz: 'archive',
  tgz: 'archive',
  rar: 'archive',
  '7z': 'archive',
  ttf: 'font',
  otf: 'font',
  woff: 'font',
  woff2: 'font',
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  flac: 'audio',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mkv: 'video',
};

/** Config files named after their tool (vite.config.ts, eslint.config.js, tailwind.config.cjs …). */
const CONFIG_FILE = /^(vite|vitest|webpack|rollup|eslint|prettier|babel|tailwind|postcss|jest|playwright|svelte|next|nuxt|astro)\.config\.[cm]?[jt]s$/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/**
 * What a folder usually holds, from its name: the tree colours it and adds a small emblem.
 * `undefined` for an ordinary folder.
 */
const FOLDER_KINDS: Readonly<Record<string, string>> = {
  src: 'src',
  source: 'src',
  app: 'src',
  components: 'components',
  component: 'components',
  ui: 'components',
  widgets: 'components',
  views: 'components',
  pages: 'components',
  assets: 'assets',
  images: 'assets',
  img: 'assets',
  icons: 'assets',
  media: 'assets',
  public: 'assets',
  static: 'assets',
  fonts: 'assets',
  styles: 'styles',
  style: 'styles',
  css: 'styles',
  scss: 'styles',
  theme: 'styles',
  themes: 'styles',
  test: 'test',
  tests: 'test',
  __tests__: 'test',
  spec: 'test',
  specs: 'test',
  e2e: 'test',
  cypress: 'test',
  docs: 'docs',
  doc: 'docs',
  documentation: 'docs',
  config: 'config',
  configs: 'config',
  '.config': 'config',
  settings: 'config',
  scripts: 'scripts',
  script: 'scripts',
  bin: 'scripts',
  tools: 'scripts',
  '.git': 'git',
  '.github': 'github',
  '.gitlab': 'github',
  '.husky': 'git',
  '.vscode': 'vscode',
  '.idea': 'vscode',
  dist: 'dist',
  build: 'dist',
  out: 'dist',
  target: 'dist',
  release: 'dist',
  '.next': 'dist',
  coverage: 'dist',
  api: 'api',
  server: 'api',
  backend: 'api',
  services: 'api',
  service: 'api',
  routes: 'api',
  controllers: 'api',
  'src-tauri': 'api',
  lib: 'lib',
  libs: 'lib',
  utils: 'lib',
  util: 'lib',
  helpers: 'lib',
  hooks: 'lib',
  shared: 'lib',
  common: 'lib',
  core: 'lib',
  stores: 'lib',
  store: 'lib',
  database: 'database',
  db: 'database',
  migrations: 'database',
  models: 'database',
  schema: 'database',
  prisma: 'database',
  modules: 'modules',
  packages: 'modules',
  node_modules: 'node_modules',
};

export function folderKind(name: string): string | undefined {
  return FOLDER_KINDS[name.toLowerCase()];
}

export function fileIconKey(name: string, kind: 'dir' | 'file' | string, expanded: boolean): FileIconKey {
  if (kind === 'dir') return expanded ? 'folder-open' : 'folder';
  const lower = name.toLowerCase();
  const named = BY_NAME[lower];
  if (named) return named;
  if (lower === '.env' || lower.startsWith('.env.')) return 'env';
  if (TEST_FILE.test(lower)) return 'test';
  if (/^tsconfig(\..+)?\.json$/.test(lower)) return 'ts-config';
  if (CONFIG_FILE.test(lower) || /^\.(eslintrc|prettierrc|babelrc|stylelintrc)\./.test(lower)) return 'config';
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return 'file';
  if (lower.endsWith('.d.ts')) return 'ts';
  return BY_EXT[lower.slice(dot + 1)] ?? 'file';
}
