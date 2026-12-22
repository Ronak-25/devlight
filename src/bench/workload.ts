/**
 * Scripted GUI workloads for `scripts/bench/measure.py workload` (Phase 9 measurements).
 *
 * Loaded only when the app starts with DEVLITE_BENCH_WORKLOAD (see src-tauri/src/perf.rs). Each
 * scenario drives the same actions the UI uses (openFile, closeTab, newTerminal …) in the real
 * window, then logs JSON lines that measure.py collects:
 *   {"event":"checkpoint","label":…}   measure.py samples memory/CPU from outside while we hold
 *   {"event":"result",…}              timings measured here (performance.now)
 *   {"event":"done"}                   the app then quits
 * Memory at each checkpoint is also read from inside (resources_snapshot, the Resources panel's
 * reader), so the two methods can be compared.
 */
import { call } from '../services/ipc';
import { resourcesService } from '../services/resources';
import { useWorkspaceStore } from '../stores/workspace';
import { useLayoutStore } from '../stores/layout';
import type { ResourceReport } from '../types/ipc';

interface Spec {
  scenario: string;
  /** Seconds to hold still at each checkpoint, so measure.py can sample from outside. */
  holdSeconds?: number;
  files?: string[];
  file?: string;
  plainFile?: string;
  chars?: number;
  intervalMs?: number;
  lsp?: boolean;
  bigFile?: string;
  bigFileBytes?: number;
  terminals?: number;
  sqlitePath?: string;
  rows?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Resolves after the next frame has been painted (rAF, then a task after it). */
function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve();
      ch.port2.postMessage(null);
    });
  });
}

async function waitFor<T>(what: string, check: () => T | null | undefined | false, timeoutMs = 60_000): Promise<T> {
  const start = performance.now();
  for (;;) {
    const v = check();
    if (v) return v;
    if (performance.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

async function log(event: Record<string, unknown>): Promise<void> {
  await call('bench_log', { line: JSON.stringify(event) });
}

function summarize(report: ResourceReport): Record<string, unknown> {
  const byKind: Record<string, number> = {};
  for (const e of report.entries) byKind[e.kind] = (byKind[e.kind] ?? 0) + e.footprintBytes;
  const mb = (b: number): number => Math.round((b / 1048576) * 10) / 10;
  return {
    totalMb: mb(report.totalFootprintBytes),
    cpuPercent: report.totalCpuPercent,
    byKindMb: Object.fromEntries(Object.entries(byKind).map(([k, v]) => [k, mb(v)])),
    entries: report.entries.map((e) => ({ kind: e.kind, label: e.label, mb: mb(e.footprintBytes), cpu: e.cpuPercent })),
  };
}

let hold = 15;

/** Logs a checkpoint with the in-app reading, then holds still while measure.py samples. */
async function checkpoint(label: string, extra: Record<string, unknown> = {}): Promise<void> {
  await sleep(5000); // let pending renders, timers and the first garbage collection settle
  const inside = summarize(await resourcesService.snapshot());
  await log({ event: 'checkpoint', label, holdSeconds: hold, inside, ...extra });
  await sleep(hold * 1000);
  // A second reading at the end of the hold, to show how much memory moved while sampling.
  await log({ event: 'checkpoint-end', label, insideAfter: summarize(await resourcesService.snapshot()) });
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

function percentile(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0;
}

const round = (n: number): number => Math.round(n * 10) / 10;

function stats(xs: number[]): Record<string, number> {
  return {
    n: xs.length,
    median: round(median(xs)),
    p95: round(percentile(xs, 95)),
    max: round(Math.max(...xs)),
    min: round(Math.min(...xs)),
  };
}

// ---- editor helpers ---------------------------------------------------------------------------

async function editor() {
  return import('../modules/editor/editorActions');
}

async function editorStore() {
  return (await import('../modules/editor/editorStore')).useEditorStore;
}

/** Opens a file and waits until it is shown with its final highlighting state. */
async function openAndSettle(path: string): Promise<{ ms: number; highlighting: string }> {
  const ed = await editor();
  const store = await editorStore();
  const t0 = performance.now();
  await ed.openFile(path, { focus: false });
  const h = await waitFor(`highlighting of ${path}`, () => {
    const m = store.getState().meta[path];
    return m && m.highlighting !== 'loading' ? m.highlighting : null;
  });
  await nextPaint();
  return { ms: round(performance.now() - t0), highlighting: h };
}

async function closeAll(): Promise<void> {
  const ed = await editor();
  const store = await editorStore();
  for (;;) {
    const pane = store.getState().panes[0];
    const path = pane?.tabs[pane.tabs.length - 1];
    if (!path) break;
    await ed.closeTab(0, path);
  }
}

async function activeView() {
  const { views } = await import('../modules/editor/registry');
  return waitFor('editor view', () => views.get(0));
}

// ---- scenarios --------------------------------------------------------------------------------

/** RAM with 10 and 30 open tabs, and after closing them. */
async function tabs(spec: Spec): Promise<void> {
  const files = spec.files ?? [];
  await checkpoint('folder-open');
  const opens: number[] = [];
  for (const [i, f] of files.entries()) {
    opens.push((await openAndSettle(f)).ms);
    if (i === 9) await checkpoint('tabs-10', { openMs: stats(opens) });
  }
  await checkpoint(`tabs-${files.length}`, { openMs: stats(opens) });
  await closeAll();
  await checkpoint('tabs-closed');
  await sleep(30_000);
  await checkpoint('tabs-closed-30s');
}

/** Typing latency and CPU: a highlighted file, the same text as plain text, optionally with LSP. */
async function typing(spec: Spec): Promise<void> {
  const chars = spec.chars ?? 300;
  const interval = spec.intervalMs ?? 50;
  const targets: { label: string; path: string; lsp: boolean }[] = [];
  if (spec.plainFile) targets.push({ label: 'plain', path: spec.plainFile, lsp: false });
  if (spec.file) targets.push({ label: spec.lsp ? 'highlighted+lsp' : 'highlighted', path: spec.file, lsp: Boolean(spec.lsp) });
  for (const t of targets) {
    const open = await openAndSettle(t.path);
    if (t.lsp) {
      const { useLspStore } = await import('../modules/lsp/lspStore');
      const server = await waitFor('language server', () => {
        const s = useLspStore.getState().docServers[t.path];
        return s && s.state !== 'starting' ? s : null;
      }, 120_000);
      if (server.state !== 'ready') throw new Error(`language server state: ${server.state} (${server.detail ?? 'no detail'})`);
      await sleep(5000); // initial project load
      await checkpoint('lsp-running');
    }
    const view = await activeView();
    // Type at the end of a line in the middle of the file, inside a new comment line.
    const line = view.state.doc.line(Math.max(1, Math.floor(view.state.doc.lines / 2)));
    view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true });
    view.dispatch(view.state.replaceSelection('\n// '));
    await nextPaint();
    await sleep(500);
    await resourcesService.snapshot(); // starts the CPU window
    const latencies: number[] = [];
    const text = 'the quick brown fox jumps over the lazy dog ';
    const started = performance.now();
    for (let i = 0; i < chars; i++) {
      const ch = text[i % text.length] ?? 'x';
      const t0 = performance.now();
      view.dispatch(view.state.update({ ...view.state.replaceSelection(ch), userEvent: 'input.type', scrollIntoView: true }));
      await nextPaint();
      latencies.push(performance.now() - t0);
      await sleep(interval);
    }
    const seconds = (performance.now() - started) / 1000;
    const during = summarize(await resourcesService.snapshot());
    await log({
      event: 'result',
      kind: 'typing',
      label: t.label,
      file: t.path,
      lines: view.state.doc.lines,
      openMs: open.ms,
      highlighting: open.highlighting,
      chars,
      intervalMs: interval,
      seconds: round(seconds),
      latencyMs: stats(latencies),
      cpuWhileTyping: { totalPercent: during.cpuPercent, entries: during.entries },
    });
  }
}

/** Time to colours on first and second open of each language, and the memory the grammars keep. */
async function languages(spec: Spec): Promise<void> {
  const files = spec.files ?? [];
  // Load the editor chunk first so the first language does not pay for it.
  const warm = files.find((f) => f.endsWith('.txt'));
  if (warm) {
    await openAndSettle(warm);
    await closeAll();
  }
  await checkpoint('before-languages');
  const results: Record<string, unknown>[] = [];
  for (const f of files) {
    if (f === warm) continue;
    const first = await openAndSettle(f);
    await closeAll();
    const second = await openAndSettle(f);
    await closeAll();
    results.push({ file: f.slice(f.lastIndexOf('/') + 1), firstMs: first.ms, secondMs: second.ms, highlighting: first.highlighting });
  }
  await log({ event: 'result', kind: 'languages', results });
  await checkpoint('after-languages', { count: results.length });
}

/** Memory per terminal, and throughput with a large output. */
async function terminal(spec: Spec): Promise<void> {
  const term = await import('../modules/terminal/terminalActions');
  const { terminalService } = await import('../services/terminal');
  await checkpoint('no-terminal');
  const first = await term.newTerminal();
  if (first === null) throw new Error('could not start a terminal');
  await sleep(3000); // login shell startup
  await checkpoint('terminal-1');
  const count = spec.terminals ?? 5;
  const more: number[] = [];
  for (let i = 1; i < count; i++) {
    const id = await term.newTerminal();
    if (id !== null) more.push(id);
  }
  await sleep(3000);
  await checkpoint(`terminal-${count}`);

  if (spec.bigFile) {
    const inst = term.terminalInstance(first);
    if (!inst) throw new Error('terminal instance missing');
    const useTerminal = (await import('../modules/terminal/terminalStore')).setActiveTerminal;
    useTerminal(first);
    await nextPaint();
    // The marker is printed with %s so the echoed command line does not contain it.
    const marker = '__DEVLITE_BENCH_DONE__';
    const buffer = (): string => {
      const b = inst.term.buffer.active;
      const out: string[] = [];
      for (let y = Math.max(0, b.length - 6); y < b.length; y++) out.push(b.getLine(y)?.translateToString(true) ?? '');
      return out.join('\n');
    };
    // Count what xterm actually parsed, so the figure cannot come from a command that failed.
    let parsedBytes = 0;
    const origWrite = inst.term.write.bind(inst.term);
    inst.term.write = ((data: string | Uint8Array, cb?: () => void) => {
      parsedBytes += typeof data === 'string' ? data.length : data.byteLength;
      origWrite(data, cb);
    }) as typeof inst.term.write;
    // A fresh prompt first: an interactive shell can drop keys typed while it redraws.
    await terminalService.write(first, '\r');
    await sleep(1500);
    await resourcesService.snapshot();
    const t0 = performance.now();
    await terminalService.write(first, `cat '${spec.bigFile}'; printf '__DEVLITE_BENCH_%s__\\n' DONE\r`);
    await waitFor('cat to finish', () => buffer().includes(marker), 600_000);
    inst.term.write = origWrite;
    await nextPaint();
    const seconds = (performance.now() - t0) / 1000;
    const during = summarize(await resourcesService.snapshot());
    const mb = (spec.bigFileBytes ?? 0) / 1048576;
    if (parsedBytes < (spec.bigFileBytes ?? 0)) {
      throw new Error(`only ${parsedBytes} bytes reached the terminal (expected ${spec.bigFileBytes}): ${buffer().slice(-200)}`);
    }
    await log({
      event: 'result',
      kind: 'terminal-throughput',
      megabytes: round(mb),
      seconds: round(seconds),
      mbPerSecond: round(mb / seconds),
      bytesWrittenToXterm: parsedBytes,
      screenTail: buffer().slice(-300),
      cpuDuring: { totalPercent: during.cpuPercent, entries: during.entries },
    });
    await checkpoint('after-large-output');
  }
  for (const id of more) await term.closeTerminal(id);
  await sleep(2000);
  await checkpoint('terminal-1-after-closing-others');
}

/** Large Markdown document: time to the painted preview and memory with the preview open. */
async function markdown(spec: Spec): Promise<void> {
  if (!spec.file) throw new Error('markdown: no file');
  await openAndSettle(spec.file);
  await checkpoint('md-open-no-preview');
  const t0 = performance.now();
  const layout = useLayoutStore.getState();
  if (!layout.visible.right) layout.toggle('right');
  const box = await waitFor('preview', () => {
    const el = document.querySelector<HTMLElement>('.md-preview');
    return el && el.childElementCount > 0 ? el : null;
  }, 120_000);
  await nextPaint();
  const ms = round(performance.now() - t0);
  await log({ event: 'result', kind: 'markdown-preview', ms, elements: box.querySelectorAll('*').length });
  await checkpoint('md-preview-open', { previewMs: ms });
  layout.toggle('right');
  await checkpoint('md-preview-closed');
}

/** Source Control on a repository with thousands of changes. */
async function git(): Promise<void> {
  const { useGitStore } = await import('../modules/git/gitStore');
  const { showSourceControl } = await import('../modules/git/gitActions');
  const status = await waitFor('git status', () => useGitStore.getState().status, 120_000);
  await checkpoint('repo-open', { changes: status.entries.length, statusMs: status.elapsedMs });
  const t0 = performance.now();
  showSourceControl();
  await waitFor('source control rows', () => document.querySelector('.scm__row'), 60_000);
  await nextPaint();
  const ms = round(performance.now() - t0);
  const rows = document.querySelectorAll('.scm__row').length;
  await log({ event: 'result', kind: 'source-control', changes: status.entries.length, truncated: status.truncated, statusMs: status.elapsedMs, showMs: ms, domRows: rows });
  await checkpoint('source-control-open', { showMs: ms });
}

/** A SQLite table of `rows` rows in the result grid. Uses a temporary saved connection. */
async function database(spec: Spec): Promise<void> {
  if (!spec.sqlitePath) throw new Error('database: no sqlitePath');
  const { databaseService } = await import('../services/database');
  const db = await import('../modules/database/dbActions');
  const { useDbStore } = await import('../modules/database/dbStore');
  const rows = spec.rows ?? 10_000;
  await checkpoint('no-database');
  const saved = await databaseService.save(
    null,
    {
      name: 'devlite-bench (temporary)',
      kind: 'sqlite',
      host: '',
      port: null,
      user: '',
      database: '',
      path: spec.sqlitePath,
      options: '',
      tls: 'disable',
      readOnly: true,
      hasPassword: false,
    },
    { kind: 'keep' },
  );
  try {
    await db.loadConnections();
    db.showDatabasePanel();
    db.setActive(saved.id);
    db.setMaxRows(rows);
    await nextPaint();
    const t0 = performance.now();
    await db.runQuery(saved.id, 'SELECT * FROM bench');
    const out = useDbStore.getState().output[saved.id];
    if (!out || out.error) throw new Error(`query failed: ${out?.error ?? useDbStore.getState().errors[saved.id] ?? 'no output'}`);
    await waitFor('result grid', () => document.querySelector('.grid__row'), 60_000);
    await nextPaint();
    const ms = round(performance.now() - t0);
    const set = out.results[0];
    await log({
      event: 'result',
      kind: 'database-grid',
      rowsKept: set?.rows.length,
      totalRows: set?.totalRows,
      columns: set?.columns.length,
      backendMs: out.elapsedMs,
      toGridMs: ms,
      domRows: document.querySelectorAll('.grid__row').length,
    });
    await checkpoint('grid-open', { rows: set?.rows.length });
    await db.disconnect(saved.id);
  } finally {
    await databaseService.remove(saved.id).catch(() => undefined);
  }
}

/**
 * The Claude tab (claude.ai in a webview of its own): memory and CPU before it is ever opened,
 * open, hidden behind the project, shown again, closed, reopened and closed again. The same
 * calls the tab strip makes. `loadSeconds`: time given to claude.ai to load and settle.
 */
async function claude(spec: Spec & { loadSeconds?: number }): Promise<void> {
  const { claudeTabService } = await import('../services/claudeTab');
  const { workspaceService } = await import('../services/workspace');
  const { claudeInsets, refreshProjectTabs, useProjectTabs } = await import('../stores/projectTabs');
  const load = (spec.loadSeconds ?? 25) * 1000;
  const project = await waitFor('project tab', () => useProjectTabs.getState().tabs.find((t) => t.active)?.label);
  const step = async (what: string, run: () => Promise<unknown>): Promise<void> => {
    const t0 = performance.now();
    await run();
    refreshProjectTabs();
    await log({ event: 'result', kind: 'claude-tab', label: what, ms: round(performance.now() - t0), claude: useProjectTabs.getState().claude });
  };

  await checkpoint('claude-never-opened');
  await step('open', () => claudeTabService.open(claudeInsets()));
  await sleep(load);
  await checkpoint('claude-open', { claude: useProjectTabs.getState().claude });
  await step('switch-to-project', () => workspaceService.switchTab(project));
  await checkpoint('claude-hidden');
  await sleep(30_000);
  await checkpoint('claude-hidden-longer');
  await step('show-again', () => claudeTabService.open(claudeInsets()));
  await checkpoint('claude-shown-again');
  await step('close', () => claudeTabService.close());
  await checkpoint('claude-closed');
  await step('reopen', () => claudeTabService.open(claudeInsets()));
  await sleep(load);
  await checkpoint('claude-reopened');
  await step('close-again', () => claudeTabService.close());
  await checkpoint('claude-closed-again');
}

const SCENARIOS: Record<string, (spec: Spec) => Promise<void>> = { tabs, typing, languages, terminal, markdown, git, database, claude };

export async function run(raw: unknown): Promise<void> {
  const spec = raw as Spec;
  hold = spec.holdSeconds ?? hold;
  try {
    const scenario = SCENARIOS[spec.scenario];
    if (!scenario) throw new Error(`unknown scenario ${spec.scenario}`);
    await waitFor('workspace', () => useWorkspaceStore.getState().current, 30_000);
    await log({ event: 'start', scenario: spec.scenario });
    await scenario(spec);
    await log({ event: 'done' });
  } catch (e) {
    await log({ event: 'error', message: e instanceof Error ? e.message : String(e), stack: e instanceof Error ? e.stack : undefined }).catch(
      () => undefined,
    );
  } finally {
    await call('quit_app');
  }
}
