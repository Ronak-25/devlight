/** Finds the tests in a file's text, for the ▶ beside each. Reads lines, not the syntax: good in half-typed files too. */
export interface TestMark {
  /** As the runner names it. */
  name: string;
  /** From 1. */
  line: number;
  /** Holds others: running it runs those. */
  group: boolean;
}

const JS = new Set(['javascript', 'jsx', 'typescript', 'tsx']);
const JS_FILE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|\/__tests__\/[^/]+\.[cm]?[jt]sx?)$/;

/** Whether files with this name can hold tests. Rust has them in any file. */
export function mayHaveTests(path: string, language: string): boolean {
  if (JS.has(language)) return JS_FILE.test(path);
  if (language === 'python') return /(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$/.test(path);
  if (language === 'go') return path.endsWith('_test.go');
  return language === 'rust';
}

const JS_TEST = /^(\s*)(describe|suite|context|it|test)(?:\.(?:only|concurrent|sequential))*\s*\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\$]|\\.|\$(?!\{))*)`)\s*,/;
const width = (indent: string): number => indent.replace(/\t/g, '    ').length;

export function findTests(lines: Iterable<string>, language: string): TestMark[] {
  const out: TestMark[] = [];
  /** What the line is inside, by how far it is indented. */
  const inside: { indent: number; name: string; mark: TestMark | null }[] = [];
  const at = (indent: number): string[] => {
    while (inside.length > 0 && inside[inside.length - 1]!.indent >= indent) inside.pop();
    return inside.map((x) => x.name);
  };
  let n = 0;
  if (JS.has(language)) {
    for (const line of lines) {
      n++;
      const m = JS_TEST.exec(line);
      if (!m) continue;
      const indent = width(m[1]!);
      const title = (m[3] ?? m[4] ?? m[5] ?? '').replace(/\\(.)/g, '$1');
      const group = m[2] === 'describe' || m[2] === 'suite' || m[2] === 'context';
      const mark = { name: [...at(indent), title].join(' '), line: n, group };
      out.push(mark);
      if (group) inside.push({ indent, name: title, mark });
    }
  } else if (language === 'python') {
    for (const line of lines) {
      n++;
      const m = /^(\s*)(?:(class)\s+(Test\w*)|(?:async\s+)?def\s+(test\w*)\s*\()/.exec(line);
      if (!m) {
        const other = /^(\s*)class\s/.exec(line);
        if (other) at(width(other[1]!)); // a class that holds no tests: the one before it is over
        continue;
      }
      const indent = width(m[1]!);
      const names = at(indent);
      if (indent > 0 && names.length === 0) continue; // inside something that is no test class
      const title = m[3] ?? m[4]!;
      const mark = { name: [...names, title].join(' '), line: n, group: m[2] !== undefined };
      out.push(mark);
      if (mark.group) inside.push({ indent, name: title, mark });
    }
  } else if (language === 'go') {
    for (const line of lines) {
      n++;
      const m = /^func (Test(?![a-z])\w*)\(\s*\w+\s+\*testing\.T\b/.exec(line);
      if (m) out.push({ name: m[1]!, line: n, group: false });
    }
  } else if (language === 'rust') {
    let next = false;
    for (const line of lines) {
      n++;
      const mod = /^(\s*)(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*\{/.exec(line);
      if (mod) {
        const indent = width(mod[1]!);
        const mark = { name: [...at(indent), mod[2]!].join('::'), line: n, group: true };
        inside.push({ indent, name: mod[2]!, mark });
        next = false;
        continue;
      }
      if (/^\s*#\[(?:\w+::)*test\b/.test(line)) next = true;
      const fn = next ? /^(\s*)(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/.exec(line) : null;
      if (!fn) continue;
      next = false;
      const names = at(width(fn[1]!));
      // A module gets its ▶ with its first test.
      for (const x of inside) {
        if (x.mark) out.push(x.mark);
        x.mark = null;
      }
      out.push({ name: [...names, fn[2]!].join('::'), line: n, group: false });
    }
  }
  return out;
}
