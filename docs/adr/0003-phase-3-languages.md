# ADR 0003 — Phase 3: language support

## Decision

- **One registry** (`src/modules/languages/registry.ts`): each language is a descriptor with
  detection data (extensions, file names, name patterns, shebang interpreters, fence aliases) and a
  `load()` that is a dynamic `import()`. Vite turns each into its own chunk.
- **Grammars**: official Lezer packages where they exist (JS/TS/JSX/TSX, HTML, CSS, SCSS/Sass, JSON,
  Vue, Python, Java, PHP, Go, Rust, C/C++, SQL dialects, YAML, XML, Markdown);
  `@replit/codemirror-lang-svelte` for Svelte; `@codemirror/legacy-modes` stream parsers for Ruby,
  C#, Dockerfile, Shell, PowerShell, TOML, Properties/INI/.env and Diff.
- **GraphQL** uses a small stream parser written here (`graphql.ts`). `cm6-graphql` was rejected:
  it requires the full `graphql` runtime and a linter, which we would load just for colours.
- **MongoDB** files (`.mongodb`, `.mongodb.js`) use the JavaScript grammar: Mongo shell scripts are
  JavaScript. There is no separate Mongo grammar.
- **SQL dialects**: `.sql` → Standard SQL; `.pgsql/.psql` → PostgreSQL; `.mysql` → MySQL; SQLite is
  available from the language picker (it has no common extension).
- **Detection order**: exact file name → name pattern → longest matching extension (so
  `x.mongodb.js` beats `.js`, `types.d.ts` stays TypeScript) → shebang → plain text. Synchronous
  and pure; tested for every language.
- **Loading**: the likely grammar starts loading in parallel with the file read; the document opens
  immediately as plain text with indentation folding and the grammar is swapped in through a
  compartment when it arrives. Loads are cached per language and retried after a failure.
- **Folding**: Lezer grammars provide structural folding; stream-mode languages keep the Phase 2
  indentation folding.
- **Large files (> 2 MB)** open without a grammar; the status bar offers "Enable highlighting".
  Parsing is incremental and viewport-limited, but a full parse of a big file still costs CPU and
  memory, so it is opt-in.
- **One highlight style** for all languages, coloured through CSS variables, so the light/dark
  switch needs no reconfiguration.
- **Change language**: click the language name in the status bar. No keyboard shortcut yet
  (the obvious ones collide with editor commands such as ⌘⇧L "select all occurrences").

## Consequences

- Startup chunk +14 KB gzip (highlight runtime). Grammars cost nothing until used.
- Memory per loaded grammar is not measured yet (see perf/phase-3.md).
