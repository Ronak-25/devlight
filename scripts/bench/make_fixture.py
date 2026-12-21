#!/usr/bin/env python3
"""Generates a synthetic workspace for large-project tests.

  python3 scripts/bench/make_fixture.py /tmp/devlite-50k --files 50000

Creates `files` source files spread over nested directories (about 50 per folder), plus a
`node_modules` tree of the same size that DevLite must ignore. Deterministic, standard library only.
"""
import argparse
import os
import random

LINES = [
    "export function handler{n}(input: string): number {{",
    "  const value = input.length * {n};",
    "  // TODO: refactor handler{n}",
    "  return value + {n};",
    "}}",
]


def write_tree(root: str, count: int, prefix: str) -> None:
    rnd = random.Random(42)
    for i in range(count):
        d = os.path.join(root, f"{prefix}{i // 2500}", f"mod{(i // 50) % 50}")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, f"file{i}.ts"), "w") as f:
            for _ in range(rnd.randint(10, 40)):
                f.write(rnd.choice(LINES).format(n=i) + "\n")


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("dest")
    p.add_argument("--files", type=int, default=50_000)
    a = p.parse_args()
    os.makedirs(a.dest, exist_ok=True)
    write_tree(os.path.join(a.dest, "src"), a.files, "pkg")
    write_tree(os.path.join(a.dest, "node_modules"), a.files, "dep")
    with open(os.path.join(a.dest, "README.md"), "w") as f:
        f.write("# Synthetic workspace\n")
    print(f"created {a.files} source files (+ {a.files} in node_modules) in {a.dest}")


if __name__ == "__main__":
    main()
