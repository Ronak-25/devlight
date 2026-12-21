#!/usr/bin/env python3
"""Generates the inputs for the Phase 9 GUI measurements (docs/perf/phase-9.md).

  python3 scripts/bench/make_phase9_fixtures.py /tmp/devlite-phase9

Deterministic, standard library only (plus `git` for the Source Control fixture). Creates:

  project/     a copy of DevLite's own sources (the "same project, same files" for DevLite and VS Code)
  typing/      big.ts (5,000 lines of valid TypeScript), big.txt (the same text), tsconfig.json
  languages/   one file per language mode (samples from highlight.test.ts), plus warm.txt
  terminal/    big-output.txt (100 MiB of text)
  markdown/    big.md (about 1 MB: headings, paragraphs, lists, tables, code blocks)
  gitrepo/     a repository with 5,000 modified and 1,000 untracked files
  database/    bench.sqlite with table `bench` (10,000 rows x 50 columns)
  manifest.json  the paths the workloads use
"""
import argparse
import ast
import json
import os
import random
import re
import shutil
import sqlite3
import subprocess

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
COPY = ["src", "src-tauri/src", "docs", "scripts", "e2e", "README.md", "package.json", "tsconfig.json",
        "tsconfig.node.json", "index.html", "vite.config.ts", "src-tauri/Cargo.toml", "src-tauri/tauri.conf.json"]

# Language id -> file name for its sample (first extension of the language in registry.ts).
FILE_FOR = {
    "javascript": "sample.js", "jsx": "sample.jsx", "typescript": "sample.ts", "tsx": "sample.tsx",
    "json": "sample.json", "html": "sample.html", "css": "sample.css", "scss": "sample.scss",
    "sass": "sample.sass", "vue": "sample.vue", "svelte": "sample.svelte", "python": "sample.py",
    "java": "Sample.java", "php": "sample.php", "go": "sample.go", "rust": "sample.rs", "c": "sample.c",
    "cpp": "sample.cpp", "ruby": "sample.rb", "csharp": "sample.cs", "sql": "sample.sql",
    "postgresql": "sample.pgsql", "mysql": "sample.mysql", "mongodb": "sample.mongodb", "yaml": "sample.yaml",
    "xml": "sample.xml", "markdown": "sample.md", "dockerfile": "Dockerfile", "shell": "sample.sh",
    "powershell": "sample.ps1", "toml": "sample.toml", "graphql": "sample.graphql",
    "properties": "sample.ini", "diff": "sample.diff",
}


def copy_project(dest: str) -> list[str]:
    for rel in COPY:
        src = os.path.join(REPO, rel)
        dst = os.path.join(dest, rel)
        if os.path.isdir(src):
            shutil.copytree(src, dst, ignore=shutil.ignore_patterns("node_modules", "target", "dist", "raw"))
        elif os.path.exists(src):
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst)
    # 30 tabs: the largest source files (TypeScript, TSX, Rust, SCSS), largest first.
    candidates = []
    for root, _, files in os.walk(dest):
        for f in files:
            if f.endswith((".ts", ".tsx", ".rs", ".scss")):
                p = os.path.join(root, f)
                candidates.append((os.path.getsize(p), p))
    candidates.sort(key=lambda c: (-c[0], c[1]))
    return [p for _, p in candidates[:30]]


def typing(dest: str) -> tuple[str, str]:
    os.makedirs(dest)
    lines = []
    for i in range(1000):
        lines += [
            f"export function handler{i}(input: string, scale: number): number {{",
            f"  const value = input.length * scale + {i};",
            f"  // handler {i}: deterministic filler for the typing benchmark",
            f"  return value > {i * 3} ? value - {i} : value + {i};",
            "}",
        ]
    text = "\n".join(lines) + "\n"
    for name in ("big.ts", "big.txt"):
        with open(os.path.join(dest, name), "w") as f:
            f.write(text)
    with open(os.path.join(dest, "tsconfig.json"), "w") as f:
        json.dump({"compilerOptions": {"strict": True, "target": "ES2022", "module": "ESNext", "noEmit": True},
                   "include": ["big.ts"]}, f, indent=2)
    return os.path.join(dest, "big.ts"), os.path.join(dest, "big.txt")


def languages(dest: str) -> list[str]:
    os.makedirs(dest)
    test = open(os.path.join(REPO, "src/modules/languages/highlight.test.ts")).read()
    block = test[test.index("const SAMPLES"):test.index("\n};", test.index("const SAMPLES"))]
    samples = {m.group(1): ast.literal_eval(m.group(2))
               for m in re.finditer(r"^\s+(\w+): ('(?:[^'\\]|\\.)*'),?$", block, re.M)}
    paths = []
    warm = os.path.join(dest, "warm.txt")
    with open(warm, "w") as f:
        f.write("plain text, opened first to load the editor chunk\n")
    paths.append(warm)
    for lang, name in FILE_FOR.items():
        sample = samples[lang]
        p = os.path.join(dest, name)
        with open(p, "w") as f:
            # About 200 lines: big enough to parse, small enough to stay under every size limit.
            reps = max(1, 200 // (sample.count("\n") + 1))
            f.write("\n".join([sample] * reps) + "\n")
        paths.append(p)
    return paths


def terminal(dest: str) -> tuple[str, int]:
    os.makedirs(dest)
    p = os.path.join(dest, "big-output.txt")
    size = 100 * 1024 * 1024
    line = b"DevLite terminal throughput line 0123456789 abcdefghijklmnopqrstuvwxyz ABCDEFGHIJ\n"
    with open(p, "wb") as f:
        written = 0
        block = line * 4096
        while written + len(block) <= size:
            f.write(block)
            written += len(block)
        f.write(line * ((size - written) // len(line)))
    return p, os.path.getsize(p)


def markdown(dest: str) -> str:
    os.makedirs(dest)
    rnd = random.Random(7)
    words = "editor memory process terminal preview latency render sample table code fast light".split()
    out = ["# Large Markdown document\n"]
    for s in range(400):
        out.append(f"\n## Section {s}\n\n")
        for _ in range(3):
            out.append(" ".join(rnd.choice(words) for _ in range(60)) + " **bold** *em* `code` [link](https://example.com).\n\n")
        out.append("- item one\n- item two\n  - nested item\n- [x] done task\n\n")
        out.append("| a | b | c |\n|---|---|---|\n" + "".join(f"| {i} | {rnd.choice(words)} | {i * s} |\n" for i in range(5)) + "\n")
        out.append("```ts\nexport function f" + str(s) + "(x: number): number {\n  return x * 2;\n}\n```\n")
    p = os.path.join(dest, "big.md")
    with open(p, "w") as f:
        f.write("".join(out))
    return p


def gitrepo(dest: str, tracked: int, untracked: int) -> None:
    os.makedirs(dest)
    git = ["git", "-C", dest, "-c", "user.name=DevLite bench", "-c", "user.email=bench@example.invalid",
           "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"]
    subprocess.run(git + ["init", "-q", "-b", "main"], check=True)
    for i in range(tracked):
        d = os.path.join(dest, f"pkg{i // 500}")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, f"file{i}.ts"), "w") as f:
            f.write(f"export const value{i} = {i};\n")
    subprocess.run(git + ["add", "-A"], check=True)
    subprocess.run(git + ["commit", "-q", "-m", "fixture"], check=True)
    for i in range(tracked):
        with open(os.path.join(dest, f"pkg{i // 500}", f"file{i}.ts"), "a") as f:
            f.write(f"export const changed{i} = true;\n")
    os.makedirs(os.path.join(dest, "new"))
    for i in range(untracked):
        with open(os.path.join(dest, "new", f"untracked{i}.ts"), "w") as f:
            f.write(f"export const fresh{i} = {i};\n")


def database(dest: str, rows: int, cols: int) -> str:
    os.makedirs(dest)
    p = os.path.join(dest, "bench.sqlite")
    con = sqlite3.connect(p)
    names = [f"c{i:02d}" for i in range(cols)]
    con.execute("CREATE TABLE bench (" + ", ".join(f"{n} TEXT" for n in names) + ")")
    rnd = random.Random(11)
    con.executemany(
        "INSERT INTO bench VALUES (" + ", ".join("?" * cols) + ")",
        ([f"r{r}-{rnd.randint(0, 999999)}" for _ in range(cols)] for r in range(rows)),
    )
    con.commit()
    con.close()
    return p


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("dest")
    a = p.parse_args()
    dest = os.path.abspath(a.dest)
    if os.path.exists(dest):
        raise SystemExit(f"{dest} exists; remove it first")
    os.makedirs(dest)
    tabs = copy_project(os.path.join(dest, "project"))
    big_ts, big_txt = typing(os.path.join(dest, "typing"))
    langs = languages(os.path.join(dest, "languages"))
    big_out, big_out_bytes = terminal(os.path.join(dest, "terminal"))
    md = markdown(os.path.join(dest, "markdown"))
    gitrepo(os.path.join(dest, "gitrepo"), 5000, 1000)
    sqlite_path = database(os.path.join(dest, "database"), 10_000, 50)
    manifest = {
        "project": os.path.join(dest, "project"),
        "tabs": tabs,
        "typing": {"folder": os.path.join(dest, "typing"), "file": big_ts, "plainFile": big_txt},
        "languages": {"folder": os.path.join(dest, "languages"), "files": langs},
        "terminal": {"folder": os.path.join(dest, "terminal"), "bigFile": big_out, "bigFileBytes": big_out_bytes},
        "markdown": {"folder": os.path.join(dest, "markdown"), "file": md},
        "git": {"folder": os.path.join(dest, "gitrepo"), "modified": 5000, "untracked": 1000},
        "database": {"folder": os.path.join(dest, "database"), "sqlitePath": sqlite_path, "rows": 10_000, "columns": 50},
    }
    with open(os.path.join(dest, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=2)
    print(f"fixtures in {dest}; paths in {os.path.join(dest, 'manifest.json')}")


if __name__ == "__main__":
    main()
