import type { LanguageDescription, LanguageSupport, StreamParser } from '@codemirror/language';

/**
 * Every supported language is one descriptor: detection data plus a lazy grammar loader.
 * Each `load` is a dynamic import, so Vite emits each grammar as its own chunk that is
 * fetched (from the local bundle) only when a file of that language is opened.
 */
export interface LanguageDescriptor {
  id: string;
  name: string;
  /** Lowercase, with leading dot. Compound extensions (".d.ts") are allowed. */
  extensions?: readonly string[];
  /** Exact file names, matched case-insensitively. */
  filenames?: readonly string[];
  filenamePatterns?: readonly RegExp[];
  /** Shebang interpreters (`#!/usr/bin/env python3` → "python3"). */
  interpreters?: readonly string[];
  /** Extra names for Markdown code fences. */
  aliases?: readonly string[];
  /** True when the grammar provides structural folding (Lezer). Stream modes fold by indentation. */
  syntaxFolding: boolean;
  load?: () => Promise<LanguageSupport>;
}

// @codemirror/language is imported only when a grammar loads (it pulls in the editor core).
const stream = async (mode: Promise<StreamParser<unknown>>): Promise<LanguageSupport> => {
  const [{ LanguageSupport: Support, StreamLanguage }, parser] = await Promise.all([import('@codemirror/language'), mode]);
  return new Support(StreamLanguage.define(parser));
};

export const PLAINTEXT_ID = 'plaintext';

export const LANGUAGES: readonly LanguageDescriptor[] = [
  { id: PLAINTEXT_ID, name: 'Plain Text', extensions: ['.txt', '.text', '.log'], syntaxFolding: false },

  // ---- Frontend
  {
    id: 'javascript',
    name: 'JavaScript',
    extensions: ['.js', '.mjs', '.cjs'],
    interpreters: ['node', 'nodejs', 'deno', 'bun'],
    aliases: ['js', 'node'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-javascript').then((m) => m.javascript()),
  },
  {
    id: 'jsx',
    name: 'JavaScript JSX',
    extensions: ['.jsx'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true })),
  },
  {
    id: 'typescript',
    name: 'TypeScript',
    extensions: ['.ts', '.mts', '.cts'],
    interpreters: ['ts-node', 'tsx'],
    aliases: ['ts'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ typescript: true })),
  },
  {
    id: 'tsx',
    name: 'TypeScript JSX',
    extensions: ['.tsx'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true, typescript: true })),
  },
  {
    id: 'json',
    name: 'JSON',
    extensions: ['.json', '.jsonc', '.json5', '.webmanifest', '.code-workspace'],
    filenames: ['.babelrc', '.eslintrc', '.prettierrc', 'composer.lock'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-json').then((m) => m.json()),
  },
  {
    id: 'html',
    name: 'HTML',
    extensions: ['.html', '.htm', '.xhtml'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-html').then((m) => m.html()),
  },
  {
    id: 'css',
    name: 'CSS',
    extensions: ['.css'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-css').then((m) => m.css()),
  },
  {
    id: 'scss',
    name: 'SCSS',
    extensions: ['.scss'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-sass').then((m) => m.sass()),
  },
  {
    id: 'sass',
    name: 'Sass',
    extensions: ['.sass'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-sass').then((m) => m.sass({ indented: true })),
  },
  {
    id: 'vue',
    name: 'Vue',
    extensions: ['.vue'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-vue').then((m) => m.vue()),
  },
  {
    id: 'svelte',
    name: 'Svelte',
    extensions: ['.svelte'],
    syntaxFolding: true,
    load: () => import('@replit/codemirror-lang-svelte').then((m) => m.svelte()),
  },

  // ---- Backend
  {
    id: 'python',
    name: 'Python',
    extensions: ['.py', '.pyw', '.pyi'],
    interpreters: ['python', 'python2', 'python3'],
    aliases: ['py'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-python').then((m) => m.python()),
  },
  {
    id: 'java',
    name: 'Java',
    extensions: ['.java'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-java').then((m) => m.java()),
  },
  {
    id: 'php',
    name: 'PHP',
    extensions: ['.php', '.phtml', '.php8'],
    interpreters: ['php'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-php').then((m) => m.php()),
  },
  {
    id: 'go',
    name: 'Go',
    extensions: ['.go'],
    aliases: ['golang'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-go').then((m) => m.go()),
  },
  {
    id: 'rust',
    name: 'Rust',
    extensions: ['.rs'],
    aliases: ['rs'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-rust').then((m) => m.rust()),
  },
  {
    id: 'c',
    name: 'C',
    extensions: ['.c', '.h'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  },
  {
    id: 'cpp',
    name: 'C++',
    extensions: ['.cpp', '.cc', '.cxx', '.c++', '.hpp', '.hh', '.hxx', '.ino'],
    aliases: ['c++'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  },
  {
    id: 'ruby',
    name: 'Ruby',
    extensions: ['.rb', '.rake', '.gemspec', '.ru'],
    filenames: ['Gemfile', 'Rakefile', 'Guardfile', 'Podfile', 'Vagrantfile'],
    interpreters: ['ruby'],
    aliases: ['rb'],
    syntaxFolding: false,
    load: () => stream(import('@codemirror/legacy-modes/mode/ruby').then((m) => m.ruby)),
  },
  {
    id: 'csharp',
    name: 'C#',
    extensions: ['.cs', '.csx'],
    aliases: ['cs', 'c#'],
    syntaxFolding: false,
    load: () => stream(import('@codemirror/legacy-modes/mode/clike').then((m) => m.csharp)),
  },

  // ---- Database
  {
    id: 'sql',
    name: 'SQL',
    extensions: ['.sql', '.ddl', '.dml'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-sql').then((m) => m.sql({ dialect: m.StandardSQL })),
  },
  {
    id: 'postgresql',
    name: 'PostgreSQL',
    extensions: ['.pgsql', '.psql'],
    aliases: ['postgres', 'pg'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-sql').then((m) => m.sql({ dialect: m.PostgreSQL })),
  },
  {
    id: 'mysql',
    name: 'MySQL',
    extensions: ['.mysql'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-sql').then((m) => m.sql({ dialect: m.MySQL })),
  },
  {
    id: 'sqlite',
    name: 'SQLite',
    syntaxFolding: true,
    load: () => import('@codemirror/lang-sql').then((m) => m.sql({ dialect: m.SQLite })),
  },
  {
    id: 'mongodb',
    name: 'MongoDB',
    extensions: ['.mongodb', '.mongodb.js'],
    aliases: ['mongo', 'mongosh'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-javascript').then((m) => m.javascript()),
  },

  // ---- Other
  {
    id: 'yaml',
    name: 'YAML',
    extensions: ['.yaml', '.yml'],
    filenames: ['.clang-format', '.clang-tidy'],
    aliases: ['yml'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-yaml').then((m) => m.yaml()),
  },
  {
    id: 'xml',
    name: 'XML',
    extensions: ['.xml', '.xsd', '.xsl', '.xslt', '.svg', '.plist', '.csproj', '.fsproj', '.vbproj', '.props', '.targets', '.xaml', '.pom'],
    syntaxFolding: true,
    load: () => import('@codemirror/lang-xml').then((m) => m.xml()),
  },
  {
    id: 'markdown',
    name: 'Markdown',
    extensions: ['.md', '.markdown', '.mdown', '.mkd'],
    aliases: ['md'],
    syntaxFolding: true,
    load: () =>
      Promise.all([import('@codemirror/lang-markdown'), import('@codemirror/language')]).then(([m, l]) =>
        m.markdown({ codeLanguages: codeLanguages(l.LanguageDescription) }),
      ),
  },
  {
    id: 'dockerfile',
    name: 'Dockerfile',
    extensions: ['.dockerfile'],
    filenames: ['Dockerfile', 'Containerfile'],
    filenamePatterns: [/^(docker|container)file\./i],
    aliases: ['docker'],
    syntaxFolding: false,
    load: () => stream(import('@codemirror/legacy-modes/mode/dockerfile').then((m) => m.dockerFile)),
  },
  {
    id: 'shell',
    name: 'Shell Script',
    extensions: ['.sh', '.bash', '.zsh', '.ksh', '.command'],
    filenames: ['.bashrc', '.bash_profile', '.bash_aliases', '.zshrc', '.zprofile', '.zshenv', '.profile', '.envrc', 'PKGBUILD'],
    interpreters: ['sh', 'bash', 'zsh', 'ksh', 'dash', 'ash'],
    aliases: ['bash', 'sh', 'zsh', 'console', 'shellscript'],
    syntaxFolding: false,
    load: () => stream(import('@codemirror/legacy-modes/mode/shell').then((m) => m.shell)),
  },
  {
    id: 'powershell',
    name: 'PowerShell',
    extensions: ['.ps1', '.psm1', '.psd1'],
    interpreters: ['pwsh', 'powershell'],
    aliases: ['ps1', 'pwsh'],
    syntaxFolding: false,
    load: () => stream(import('@codemirror/legacy-modes/mode/powershell').then((m) => m.powerShell)),
  },
  {
    id: 'toml',
    name: 'TOML',
    extensions: ['.toml'],
    filenames: ['Cargo.lock', 'Pipfile', 'poetry.lock'],
    syntaxFolding: false,
    load: () => stream(import('@codemirror/legacy-modes/mode/toml').then((m) => m.toml)),
  },
  {
    id: 'graphql',
    name: 'GraphQL',
    extensions: ['.graphql', '.gql', '.graphqls'],
    aliases: ['gql'],
    syntaxFolding: false,
    load: () => stream(import('./graphql').then((m) => m.graphqlMode as StreamParser<unknown>)),
  },
  {
    id: 'properties',
    name: 'Properties / INI',
    extensions: ['.ini', '.properties', '.cfg', '.env', '.editorconfig', '.gitconfig'],
    filenames: ['.env', '.editorconfig', '.gitconfig', '.npmrc'],
    filenamePatterns: [/^\.env\./i],
    aliases: ['ini', 'dotenv'],
    syntaxFolding: false,
    load: () => stream(import('@codemirror/legacy-modes/mode/properties').then((m) => m.properties)),
  },
  {
    id: 'diff',
    name: 'Diff',
    extensions: ['.diff', '.patch'],
    syntaxFolding: false,
    load: () => stream(import('@codemirror/legacy-modes/mode/diff').then((m) => m.diff)),
  },
];

const BY_ID = new Map(LANGUAGES.map((l) => [l.id, l]));

export function languageById(id: string): LanguageDescriptor | undefined {
  return BY_ID.get(id);
}

let descriptions: LanguageDescription[] | undefined;

/** Lazily-loadable languages for fenced code blocks inside Markdown. */
function codeLanguages(Description: typeof LanguageDescription): LanguageDescription[] {
  descriptions ??= LANGUAGES.flatMap((l) => {
    const load = l.load;
    if (!load) return [];
    return [
      Description.of({
        name: l.name,
        alias: [l.id, ...(l.aliases ?? [])],
        extensions: (l.extensions ?? []).map((e) => e.slice(1)),
        load,
      }),
    ];
  });
  return descriptions;
}

/** Language for a Markdown code fence info string ("ts", "python", "c++", "Dockerfile"). */
export function languageForFence(info: string): LanguageDescriptor | undefined {
  const name = info.trim().split(/[\s{]/)[0]?.toLowerCase() ?? '';
  if (!name) return undefined;
  return LANGUAGES.find(
    (l) =>
      l.id === name ||
      l.name.toLowerCase() === name ||
      (l.aliases ?? []).includes(name) ||
      (l.extensions ?? []).includes(`.${name}`),
  );
}
