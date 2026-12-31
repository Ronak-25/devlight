import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { highlightTree } from '@lezer/highlight';
import { devliteHighlightStyle } from './highlight';
import { LANGUAGES } from './registry';

/** A short, representative snippet per language. */
const SAMPLES: Record<string, string> = {
  javascript: 'import fs from "fs";\n// read\nexport function f(a) { return a + 1; }\nconst re = /x+/g;',
  jsx: 'const App = () => <div className="x">{count}</div>; // jsx',
  typescript: 'interface User { id: number; name: string }\nexport const f = (u: User): string => u.name; // ts',
  tsx: 'type P = { n: number };\nexport function C(p: P) { return <span>{p.n}</span>; }',
  json: '{ "name": "devlite", "version": 1, "private": true, "x": null }',
  html: '<!doctype html>\n<html><body class="a"><script>let x = 1;</script><!-- c --></body></html>',
  css: '.a > b:hover { color: #fff; margin: 0 4px; } /* c */',
  scss: '$c: #fff;\n.a { &:hover { color: $c; } } // c',
  sass: '$c: #fff\n.a\n  color: $c\n',
  vue: '<template><div :id="x">{{ msg }}</div></template>\n<script>export default { data() { return { msg: "hi" } } }</script>',
  svelte: '<script>let count = 0;</script>\n<button on:click={() => count++}>{count}</button>',
  python: 'import os\n# c\ndef f(x: int) -> str:\n    return "v" if x > 1 else None',
  java: 'package a;\npublic class Main { public static void main(String[] args) { int x = 1; } } // c',
  php: '<?php\nnamespace A;\nfunction f($x) { return "s" . $x; } // c',
  go: 'package main\nimport "fmt"\nfunc main() { x := 1; fmt.Println(x) } // c',
  rust: 'use std::io;\nfn main() -> Result<(), String> { let x: u32 = 1; Ok(()) } // c',
  c: '#include <stdio.h>\nint main(void) { printf("%d", 1); return 0; } /* c */',
  cpp: '#include <vector>\nnamespace a { class B { public: int f() const { return 1; } }; } // c',
  ruby: 'require "json"\n# c\nclass A < B\n  def f(x) = x + 1\nend',
  csharp: 'using System;\nnamespace A { public class B { int F() { return 1; } } } // c',
  sql: 'SELECT id, name FROM users WHERE id = 1 AND name LIKE \'a%\'; -- c',
  postgresql: 'CREATE TABLE t (id SERIAL PRIMARY KEY, data JSONB); -- c',
  mysql: 'SELECT `id` FROM `t` LIMIT 10; # c',
  sqlite: 'CREATE TABLE IF NOT EXISTS t (id INTEGER PRIMARY KEY AUTOINCREMENT); -- c',
  mongodb: 'db.users.find({ age: { $gt: 18 } }).limit(10); // c',
  yaml: 'name: "ci"\non: [push]\njobs:\n  build:\n    runs-on: ubuntu-latest # c',
  xml: '<?xml version="1.0"?>\n<project a="1"><!-- c --><dep>x</dep></project>',
  markdown: '# Title\n\nSome **bold** and *em* text with a [link](http://x).\n\n```js\nconst x = 1;\n```',
  dockerfile: 'FROM node:22\n# c\nRUN npm ci\nCMD ["node", "app.js"]',
  shell: '#!/bin/bash\n# c\nfor f in *.txt; do echo "$f"; done',
  powershell: '# c\n$x = Get-ChildItem -Path "C:\\" | Where-Object { $_.Length -gt 0 }',
  toml: '# c\n[package]\nname = "devlite"\nversion = "0.1.0"\nedition = 2021',
  graphql: '# c\nquery Q($id: ID!) { user(id: $id) @include(if: true) { name ...F } }',
  dotenv: '# c\nexport PORT=3000 # note\nDEBUG=true\nURL="https://${HOST}/x"\nKEY=a#b',
  properties: '# c\n[section]\nkey = value\nPORT=3000',
  kotlin: 'fun main() {\n  val name = "x" // c\n  println(1)\n}',
  swift: 'import Foundation\nlet x: Int = 1 // c\nfunc f() -> String { return "a" }',
  dart: 'void main() {\n  final int x = 1; // c\n  print("a");\n}',
  scala: 'object A extends App {\n  val x: Int = 1 // c\n  println("a")\n}',
  objectivec: '#import <Foundation/Foundation.h>\nint main() { NSLog(@"a"); return 0; } // c',
  r: '# c\nx <- c(1, 2)\nif (TRUE) print("a")',
  julia: '# c\nfunction f(x)\n  return "a", 1\nend',
  haskell: '-- c\nmodule Main where\nmain = putStrLn "a" >> print 1',
  lua: '-- c\nlocal function f(x)\n  return "a", 1\nend',
  perl: '# c\nmy $x = 1;\nprint "a\\n" if $x;',
  elm: 'module Main exposing (..)\n-- c\nx = "a"\ny = 1',
  clojure: '; c\n(defn f [x] (str "a" 1 :k))',
  cobol: '       IDENTIFICATION DIVISION.\n       PROCEDURE DIVISION.\n           DISPLAY "a".\n           MOVE 1 TO X.',
  protobuf: 'syntax = "proto3";\n// c\nmessage A { string name = 1; }',
  nginx: '# c\nserver {\n  listen 80;\n  server_name "a";\n  location / { return 200; }\n}',
  http: 'GET /api HTTP/1.1\nHost: example.com\nAccept: a/b',
  latex: '% c\n\\section{A}\n$x^2 + 1$ \\textbf{b}',
  elixir: '# c\ndefmodule A do\n  def f(x), do: {:ok, "a", 1}\nend',
  zig: '// c\nconst std = @import("std");\npub fn main() void { var x: u32 = 1; }',
  hcl: '# c\nvariable "a" {\n  type = string\n  default = 1\n}',
  makefile: '# c\nCC := gcc\nall: main.o\n\t$(CC) -o "a" 1',
  diff: '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new',
};

describe('every language grammar loads and highlights', () => {
  const loadable = LANGUAGES.filter((l) => l.load);

  it('has a sample for every loadable language', () => {
    expect(loadable.map((l) => l.id).filter((id) => !SAMPLES[id])).toEqual([]);
  });

  it.each(loadable.map((l) => [l.id, l] as const))('%s', async (_id, lang) => {
    const support = await lang.load!();
    const doc = SAMPLES[lang.id] ?? '';
    const state = EditorState.create({ doc, extensions: [support] });
    const tree = ensureSyntaxTree(state, doc.length, 10_000);
    expect(tree).not.toBeNull();
    const classes = new Set<string>();
    let spans = 0;
    highlightTree(tree!, devliteHighlightStyle, (_from, _to, cls) => {
      spans++;
      classes.add(cls);
    });
    // Several highlighted tokens in at least three different styles (e.g. keyword, string, comment).
    expect(spans).toBeGreaterThanOrEqual(3);
    expect(classes.size).toBeGreaterThanOrEqual(3);
  });
});
