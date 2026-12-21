import { detectLanguageId, shebangInterpreter } from './detect';

describe('detectLanguageId', () => {
  it.each([
    ['/p/app.js', 'javascript'],
    ['/p/App.JSX', 'jsx'],
    ['/p/index.ts', 'typescript'],
    ['/p/types.d.ts', 'typescript'],
    ['/p/App.tsx', 'tsx'],
    ['/p/page.html', 'html'],
    ['/p/a.css', 'css'],
    ['/p/a.scss', 'scss'],
    ['/p/package.json', 'json'],
    ['/p/C.vue', 'vue'],
    ['/p/C.svelte', 'svelte'],
    ['/p/main.py', 'python'],
    ['/p/Main.java', 'java'],
    ['/p/index.php', 'php'],
    ['/p/main.go', 'go'],
    ['/p/lib.rs', 'rust'],
    ['/p/x.c', 'c'],
    ['/p/x.hpp', 'cpp'],
    ['/p/app.rb', 'ruby'],
    ['/p/Gemfile', 'ruby'],
    ['/p/Program.cs', 'csharp'],
    ['/p/q.sql', 'sql'],
    ['/p/q.pgsql', 'postgresql'],
    ['/p/q.mysql', 'mysql'],
    ['/p/q.mongodb', 'mongodb'],
    ['/p/q.mongodb.js', 'mongodb'],
    ['/p/ci.yml', 'yaml'],
    ['/p/pom.xml', 'xml'],
    ['/p/README.md', 'markdown'],
    ['/p/Dockerfile', 'dockerfile'],
    ['/p/Dockerfile.dev', 'dockerfile'],
    ['/p/api.dockerfile', 'dockerfile'],
    ['/p/run.sh', 'shell'],
    ['/p/.zshrc', 'shell'],
    ['/p/build.ps1', 'powershell'],
    ['/p/Cargo.toml', 'toml'],
    ['/p/schema.graphql', 'graphql'],
    ['/p/.env', 'properties'],
    ['/p/.env.local', 'properties'],
    ['/p/notes', 'plaintext'],
    ['C:\\p\\main.go', 'go'],
  ])('%s → %s', (path, id) => {
    expect(detectLanguageId(path)).toBe(id);
  });

  it('uses the shebang when there is no extension', () => {
    expect(detectLanguageId('/bin/tool', '#!/usr/bin/env python3')).toBe('python');
    expect(detectLanguageId('/bin/tool', '#!/bin/bash')).toBe('shell');
    expect(detectLanguageId('/bin/tool', '#!/usr/bin/env -S node --no-warnings')).toBe('javascript');
    expect(detectLanguageId('/bin/tool', '#!/usr/bin/python3.12')).toBe('python');
  });

  it('prefers the extension over the shebang', () => {
    expect(detectLanguageId('/p/x.rb', '#!/bin/sh')).toBe('ruby');
  });
});

describe('shebangInterpreter', () => {
  it('parses env forms', () => {
    expect(shebangInterpreter('#!/usr/bin/env FOO=1 ruby -w')).toBe('ruby');
    expect(shebangInterpreter('no shebang')).toBeNull();
  });
});
