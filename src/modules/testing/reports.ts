/** What each test runner wrote, as one list. */
import type { TestReport } from '../../types/ipc';

export type TestStatus = 'passed' | 'failed' | 'skipped';

export interface TestResult {
  name: string;
  status: TestStatus;
  ms: number | null;
  message: string;
  /** Where it failed. */
  file: string | null;
  line: number | null;
}

const clean = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '');
const ORDER: Readonly<Record<TestStatus, number>> = { failed: 0, passed: 1, skipped: 2 };

/** The place in the tested file, the deepest one in it, from the text of an error. */
function placeIn(text: string, path: string): number | null {
  const name = path.split('/').pop()!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[\\s(/'"])${name}:(\\d+)`, 'm').exec(text);
  return m ? Number(m[1]) : null;
}

export function readReport(r: TestReport, path: string): TestResult[] {
  const out = clean(r.output);
  const list =
    r.runner === 'vitest' || r.runner === 'jest'
      ? jest(r.report ?? '', path)
      : r.runner === 'node'
        ? tap(out, path)
        : r.runner === 'pytest'
          ? pytest(out, path)
          : r.runner === 'cargo'
            ? cargo(out, r.cwd, path)
            : go(out, r.cwd);
  return list.sort((a, b) => ORDER[a.status] - ORDER[b.status]);
}

interface JestReport {
  testResults?: {
    name?: string;
    message?: string;
    status?: string;
    assertionResults?: { ancestorTitles?: string[]; title?: string; status?: string; duration?: number | null; failureMessages?: string[] }[];
  }[];
}

function jest(json: string, path: string): TestResult[] {
  let data: JestReport;
  try {
    data = JSON.parse(json) as JestReport;
  } catch {
    return [];
  }
  const out: TestResult[] = [];
  for (const file of data.testResults ?? []) {
    const at = file.name ?? path;
    for (const a of file.assertionResults ?? []) {
      const message = clean((a.failureMessages ?? []).join('\n'));
      out.push({
        name: [...(a.ancestorTitles ?? []).filter(Boolean), a.title ?? ''].join(' '),
        status: a.status === 'passed' ? 'passed' : a.status === 'failed' ? 'failed' : 'skipped',
        ms: a.duration ?? null,
        message,
        file: at,
        line: message ? placeIn(message, at) : null,
      });
    }
    // The file itself did not load.
    if (!file.assertionResults?.length && file.status === 'failed') {
      const message = clean(file.message ?? '');
      out.push({ name: at.split('/').pop()!, status: 'failed', ms: null, message, file: at, line: placeIn(message, at) });
    }
  }
  return out;
}

/** Node's own: a list where each test is followed by its details, indented under its group. */
function tap(text: string, path: string): TestResult[] {
  const lines = text.split('\n');
  const names: string[] = [];
  const out: TestResult[] = [];
  /** At each level: whether anything was reported inside. */
  const groups = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const depth = /^ */.exec(line)![0].length / 4;
    const sub = /^\s*# Subtest: (.*)$/.exec(line);
    if (sub) {
      names.length = depth;
      names[depth] = sub[1]!;
      if (depth > 0) groups.add(names.slice(0, depth).join('\0'));
      continue;
    }
    const m = /^\s*(not ok|ok) \d+ - (.*?)(?: # (SKIP|TODO).*)?$/.exec(line);
    if (!m) continue;
    names.length = depth;
    const own = [...names, m[2]!];
    let ms: number | null = null;
    let message = '';
    let line1: number | null = null;
    if (/^\s*---$/.test(lines[i + 1] ?? '')) {
      const block: string[] = [];
      for (i += 2; i < lines.length && !/^\s*\.\.\.$/.test(lines[i]!); i++) block.push(lines[i]!.slice(depth * 4 + 2));
      ms = Number(/^duration_ms: ([\d.]+)/m.exec(block.join('\n'))?.[1] ?? NaN);
      if (Number.isNaN(ms)) ms = null;
      const body = block.filter((l) => !/^(duration_ms|type|location|failureType|code|name):/.test(l)).join('\n');
      message = body.replace(/^error: \|-\n/, '').replace(/^error: '(.*)'$/m, '$1').replace(/^stack: \|-$/m, '').trim();
      line1 = placeIn(/^stack:[^]*/m.exec(block.join('\n'))?.[0] ?? '', path) ?? placeIn(/^location: .*$/m.exec(block.join('\n'))?.[0] ?? '', path);
    }
    if (groups.has(own.join('\0'))) continue;
    const status: TestStatus = m[3] ? 'skipped' : m[1] === 'ok' ? 'passed' : 'failed';
    out.push({ name: own.join(' '), status, ms, message: status === 'failed' ? message : '', file: path, line: status === 'failed' ? line1 : null });
  }
  return out;
}

function pytest(text: string, path: string): TestResult[] {
  const out: TestResult[] = [];
  for (const m of text.matchAll(/^\S+?\.py::(\S+?)(\[.*\])? (PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS)\b/gm)) {
    const status: TestStatus = m[3] === 'PASSED' || m[3] === 'XPASS' ? 'passed' : m[3] === 'FAILED' || m[3] === 'ERROR' ? 'failed' : 'skipped';
    out.push({ name: `${m[1]!.replaceAll('::', ' ')}${m[2] ?? ''}`, status, ms: null, message: '', file: path, line: null });
  }
  for (const m of text.matchAll(/^_{3,} (?:ERROR at \w+ of )?(.+?) _{3,}\n([^]*?)(?=^_{3,} |^={3,} |(?![^]))/gm)) {
    const name = m[1]!.replaceAll('.', ' ');
    const message = m[2]!.trim();
    const hit = out.find((t) => t.status === 'failed' && t.name === name && !t.message);
    const line = placeIn(message, path);
    if (hit) Object.assign(hit, { message, line });
    // The file itself did not load.
    else if (/^ERROR collecting /.test(m[1]!)) out.push({ name: path.split('/').pop()!, status: 'failed', ms: null, message, file: path, line });
  }
  return out;
}

function cargo(text: string, cwd: string, path: string): TestResult[] {
  const out: TestResult[] = [];
  for (const m of text.matchAll(/^test (\S+)(?: - should panic)? \.\.\. (ok|FAILED|ignored)/gm)) {
    out.push({ name: m[1]!, status: m[2] === 'ok' ? 'passed' : m[2] === 'FAILED' ? 'failed' : 'skipped', ms: null, message: '', file: path, line: null });
  }
  for (const m of text.matchAll(/^---- (\S+) stdout ----\n([^]*?)(?=^---- |^failures:|(?![^]))/gm)) {
    const hit = out.find((t) => t.name === m[1] && t.status === 'failed');
    if (!hit) continue;
    hit.message = m[2]!.replace(/^note: run with `RUST_BACKTRACE.*$/m, '').trim();
    const at = /panicked at (\S+?):(\d+):\d+/.exec(hit.message);
    if (at) {
      // Named from the workspace's folder, which can be above the package's.
      hit.file = at[1]!.startsWith('/') ? at[1]! : path.endsWith(`/${at[1]}`) ? path : `${cwd}/${at[1]}`;
      hit.line = Number(at[2]);
    }
  }
  return out;
}

function go(text: string, cwd: string): TestResult[] {
  const said = new Map<string, string>();
  const out: TestResult[] = [];
  for (const l of text.split('\n')) {
    if (!l.startsWith('{')) continue;
    let e: { Action?: string; Test?: string; Output?: string; Elapsed?: number };
    try {
      e = JSON.parse(l) as typeof e;
    } catch {
      continue;
    }
    if (!e.Test) continue;
    if (e.Action === 'output') said.set(e.Test, (said.get(e.Test) ?? '') + (e.Output ?? ''));
    const status = e.Action === 'pass' ? 'passed' : e.Action === 'fail' ? 'failed' : e.Action === 'skip' ? 'skipped' : null;
    if (!status) continue;
    const message = status === 'failed' ? (said.get(e.Test) ?? '').replace(/^\s*(=== |--- ).*\n?/gm, '').trim() : '';
    const at = /(\S+_test\.go):(\d+)/.exec(message);
    out.push({ name: e.Test, status, ms: e.Elapsed === undefined ? null : e.Elapsed * 1000, message, file: at ? `${cwd}/${at[1]}` : null, line: at ? Number(at[2]) : null });
  }
  return out;
}

/** Whether a result is the test a ▶ stands for: Rust's names begin with the file's modules, Go's end with a sub-test. */
export function belongs(result: string, mark: { name: string; group: boolean }): boolean {
  if (result === mark.name) return true;
  if (result.startsWith(`${mark.name}[`) || result.startsWith(`${mark.name}/`)) return true;
  if (mark.group && (result.startsWith(`${mark.name} `) || result.startsWith(`${mark.name}::`) || result.includes(`::${mark.name}::`))) return true;
  return result.endsWith(`::${mark.name}`);
}
