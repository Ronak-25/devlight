/**
 * Dev-only harness: the real DevLite frontend against an in-memory backend (Tauri IPC mock),
 * for end-to-end checks in a browser. Not part of the app build (vite builds index.html only).
 *   npm run dev, then open http://localhost:1420/e2e/
 * State for assertions: window.__e2e (calls, writes, files).
 */
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';

// The app runs with Tauri's `freezePrototype: true`; do the same here so code that breaks under a
// frozen Object.prototype (e.g. assigning `obj.toString`) fails these tests too.
Object.freeze(Object.prototype);

const ROOT = '/work/demo';
const files = new Map<string, string>([
  [`${ROOT}/README.md`, '# Demo\n\nHello from the harness.\n'],
  [`${ROOT}/package.json`, '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n'],
  [`${ROOT}/src/app.ts`, 'export function add(a: number, b: number): number {\n  return a + b;\n}\n'],
  [`${ROOT}/src/util.py`, 'def greet(name):\n    return f"hi {name}"\n'],
  [`${ROOT}/src/query.sql`, 'SELECT 1;\n'],
  [`${ROOT}/src/Program.cs`, 'public class Program {\n  static void Main() { }\n}\n'],
  // Binary in the app; here only listed. `read_image_file` returns the PNG below.
  [`${ROOT}/assets/logo.png`, ''],
]);
// A 48 × 32 PNG with a transparent corner.
const LOGO_PNG = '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';
// `?excel`: the project has workbooks.
if (new URLSearchParams(location.search).has('excel')) {
  for (const name of ['orders.xlsx', 'old.xls']) files.set(`${ROOT}/${name}`, '');
  files.set(`${ROOT}/export.xls`, '<table>\n  <tr><td>From a website</td></tr>\n</table>\n');
}
/** A workbook of three sheets: orders with colours, dates and a merged title; a report; an empty one. */
function excelSheet(shown: number) {
  const none = {
    names: ['Orders', 'Summary & notes', 'Empty'],
    shown,
    rows: [] as string[][],
    styles: [] as number[][],
    looks: [{}] as Record<string, unknown>[],
    lines: [] as number[],
    width: 0,
    more: false,
    keys: [] as { column: number; dates: boolean; values: (number | null)[] }[],
    columns: [] as [number, number, number][],
    heights: [] as [number, number][],
    usualWidth: null,
    usualHeight: 15,
    merged: [] as [number, number, number, number][],
    frozen: [0, 0] as [number, number],
    filter: null as number | null,
    noGrid: false,
    formulas: [] as [number, number, string][],
    links: [] as [number, number, string][],
  };
  if (shown === 1) return { ...none, width: 4, lines: [1, 3, 4], rows: [['Sales report for the first half of the year'], ['', 'Total', '', '₹ 1,25,000.00'], ['', 'Paid', '', '80%']], styles: [[], [0, 0, 0, 1], [0, 0, 0, 1]], looks: [{}, { across: 'right' }] };
  if (shown === 2) return none;
  const edge = { width: 1, line: 'solid', color: '#bfbfbf' };
  const edges = [edge, edge, edge, edge];
  const looks = [
    {},
    { bold: true, size: 160, color: '#ffffff', fill: '#1f4e78', across: 'center', down: 'center' },
    { bold: true, fill: '#d9e1f2', edges, down: 'center', wrap: true },
    { edges },
    { edges, across: 'right' },
    { edges, across: 'center', fill: '#c6efce', color: '#006100' },
    { edges, across: 'center', fill: '#ffc7ce', color: '#9c0006' },
    { edges, wrap: true, down: 'top' },
  ];
  const rows = [['Order book 2026'], ['Order No.', 'Customer', 'Order date', 'Amount', 'Status', 'Remarks', 'GST']];
  const styles = [[1, 1, 1, 1, 1, 1, 1], [2, 2, 2, 2, 2, 2, 2]];
  const dates: (number | null)[] = [null, null];
  const formulas: [number, number, string][] = [];
  for (let i = 0; i < 3000; i++) {
    const day = 46_000 + ((i * 37) % 700);
    const [y, m, d] = new Date((day - 25_569) * 86_400_000).toISOString().slice(0, 10).split('-');
    const amount = ((i * 7919) % 90_000) + 250.5;
    const show = (n: number): string => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    rows.push([`SO-${1001 + i}`, ['Asha Traders', 'Blue Harbour', 'Cedar & Sons', 'Delta Foods'][i % 4]!, `${d}/${m}/${y}`, show(amount), i % 3 ? 'Paid' : 'Due', i % 5 ? '' : 'Deliver before noon, and call the store manager first', show(amount * 0.18)]);
    styles.push([3, 3, 4, 4, i % 3 ? 5 : 6, 7, 4]);
    dates.push(day);
    formulas.push([i + 3, 6, `D${i + 3}*18%`]);
  }
  return {
    ...none,
    rows,
    styles,
    looks,
    lines: rows.map((_, i) => i + 1),
    width: 7,
    keys: [{ column: 2, dates: true, values: dates }],
    columns: [[0, 0, 12], [1, 1, 18], [2, 3, 13], [4, 4, 10], [5, 5, 26]] as [number, number, number][],
    heights: [[1, 30]] as [number, number][],
    merged: [[1, 0, 1, 6]] as [number, number, number, number][],
    frozen: [2, 1] as [number, number],
    filter: 2,
    formulas,
    links: [[3, 1, 'https://example.com/asha']] as [number, number, string][],
  };
}
const mtimes = new Map<string, number>([...files.keys()].map((p) => [p, 1_700_000_000_000]));
const kv = new Map<string, string>();
// `?session`: the demo project was closed with two files open, app.ts in front.
if (new URLSearchParams(location.search).has('session')) {
  kv.set(`session.files.1`, JSON.stringify({ files: [`${ROOT}/README.md`, `${ROOT}/src/app.ts`, `${ROOT}/gone.txt`], active: `${ROOT}/src/app.ts` }));
}
const calls: string[] = [];
// Claude (mocked): `?claude=none` starts with no credential; the requests sent, for assertions.
const ai = {
  credential: new URLSearchParams(location.search).get('claude') ?? 'key',
  requests: [] as Record<string, unknown>[],
  decisions: new Map<string, (approved: boolean) => void>(),
  cancelled: new Set<string>(),
};
const aiModels = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const writes: { path: string; content: string }[] = [];
/** Unsaved copies, test runs, the debugger, pull requests and Claude Code (mocked). */
const dev = {
  drafts: [] as Record<string, unknown>[],
  /** A workbook's sheet to show instead of the usual one. */
  excel: null as unknown,
  // `?draft`: DevLite ended with app.ts not saved.
  restore: new URLSearchParams(location.search).has('draft') ? [{ path: `${ROOT}/src/app.ts`, content: 'export const typed = 1;\n', mtimeMs: 1_700_000_000_000 }] : [],
  rules: null as Record<string, unknown> | null,
  runs: [] as Record<string, unknown>[],
  sent: [] as { command: string; arguments: Record<string, unknown> }[],
  debug: null as { onmessage?: (m: string) => void } | null,
  created: [] as Record<string, unknown>[],
  code: [] as Record<string, unknown>[],
  typed: [] as { id: unknown; data: string }[],
  told: [] as Record<string, unknown>[],
  /** Shown in the Finder. */
  shown: [] as string[],
  /** The id each terminal's shell says what is typed with. */
  said: [] as unknown[],
  settled: [] as Record<string, unknown>[],
  // `?changes`: files Claude Code changed.
  changes: new URLSearchParams(location.search).has('changes')
    ? [
        { path: `${ROOT}/src/orders.ts`, timeMs: 3, before: 'text', deleted: false },
        { path: `${ROOT}/src/pages.ts`, timeMs: 2, before: 'new', deleted: false },
        { path: `${ROOT}/.env.local`, timeMs: 1, before: 'none', deleted: false },
      ]
    : ([] as Record<string, unknown>[]),
};
const unknown = new Set<string>();
let terminals = 0;
let newWindows = 0;
const recentList = new URLSearchParams(location.search).has('recent');
/** Open Recent and Clone calls, with their arguments. */
const opened: Record<string, unknown>[] = [];
// `?git=1`: the folder is a repository with a small branched history (Git Graph tests).
const gitRepo = new URLSearchParams(location.search).has('git');
// `?repos`: a folder that holds two repositories and is none itself.
const manyRepos = new URLSearchParams(location.search).has('repos');
const repoBranch = new Map([
  ['shop-backend', 'feature/develop/SH-12-order-list/2026-01-10'],
  ['shop-frontend', 'feature/SH-12-order-form-step4-/2026-01-08'],
]);
// `?gitfail`: status reads fail until a test sets `__e2e.git.fail = false`.
const gitHealth = { fail: new URLSearchParams(location.search).has('gitfail') };
const h = (n: number) => String(n).repeat(40);
// `?biggraph`: a branchy history for looking at the Git Graph (several lanes, merges, refs).
const bigGraph = new URLSearchParams(location.search).has('biggraph');
// Project tabs of this window (the backend owns them in the app). `?tabs=N`: N more projects
// open in tabs already (for the overflow).
interface HarnessTab {
  label: string;
  name: string;
  root: string;
  active: boolean;
}
let projectTabs: HarnessTab[] = Array.from({ length: Number(new URLSearchParams(location.search).get('tabs') ?? 0) }, (_, i) => ({
  label: `main-p${i + 2}`,
  name: `project-${i + 2}`,
  root: `/work/project-${i + 2}`,
  active: false,
}));
let nextTab = projectTabs.length + 2;
function openTab(name: string, root: string): void {
  const existing = projectTabs.find((t) => t.root === root);
  const label = existing?.label ?? (root === ROOT ? 'main' : `main-p${nextTab++}`);
  if (!existing) {
    const at = projectTabs.findIndex((t) => t.active) + 1;
    projectTabs.splice(at > 0 ? at : projectTabs.length, 0, { label, name, root, active: false });
  }
  projectTabs = projectTabs.map((t) => ({ ...t, active: t.label === label }));
}
// The Claude tab (claude.ai in a native webview of its own): only its state here.
// `?claude=offline`: claude.ai cannot be reached until a test sets `__e2e.claudeNet.offline = false`.
const claudeNet = { offline: new URLSearchParams(location.search).get('claude') === 'offline' };
const CLAUDE_OFFLINE = 'DevLite could not reach claude.ai. Check your internet connection, then try again.';
let claudeTab: { open: boolean; active: boolean; error: string | null } = { open: false, active: false, error: null };
const claudeCover: boolean[] = [];
const g = (n: number): string => `${n.toString(16).padStart(4, '0')}`.repeat(10);
const bigLog = [
  [20, [19, 18], ['HEAD -> refs/heads/main', 'refs/remotes/origin/main'], 'Merge branch feature/login'],
  [18, [15], ['refs/heads/feature/login', 'refs/remotes/origin/feature/login'], 'Login form validation'],
  [19, [17, 16], [], 'Merge pull request #12 from fix/crash'],
  [16, [14], ['refs/heads/fix/crash'], 'Fix crash on empty file'],
  [17, [13], ['tag: refs/tags/v1.2.0'], 'Release 1.2.0'],
  [15, [12], [], 'Add login page'],
  [14, [13], [], 'Reproduce empty file crash'],
  [13, [11, 12], [], 'Merge branch develop'],
  [12, [10], ['refs/heads/develop', 'refs/remotes/origin/develop'], 'Settings panel'],
  [11, [9], [], 'Update README'],
  [10, [9], [], 'Theme tokens'],
  [9, [8, 7], [], 'Merge branch hotfix'],
  [7, [6], ['refs/remotes/origin/hotfix'], 'Hotfix: path on Windows'],
  [8, [6], [], 'Explorer tree'],
  [6, [5], ['tag: refs/tags/v1.0.0'], 'Release 1.0.0'],
  [5, [4], [], 'Editor tabs'],
  [4, [3], [], 'Terminal'],
  [3, [2], [], 'Search'],
  [2, [1], [], 'App shell'],
  [1, [], [], 'Initial commit'],
].map(([n, parents, refs, subject], i) => ({
  hash: g(n as number),
  parents: (parents as number[]).map(g),
  author: i % 3 ? 'Ann Lee' : 'Bo Chen',
  time: 1_700_100_000 - i * 3600,
  refs: refs as string[],
  subject: subject as string,
}));

const gitLog = bigGraph ? bigLog : [
  { hash: h(5), parents: [h(4), h(3)], author: 'Ann Lee', time: 1_700_000_500, refs: ['HEAD -> refs/heads/main', 'refs/remotes/origin/main'], subject: 'Merge branch feature' },
  { hash: h(3), parents: [h(2)], author: 'Bo Chen', time: 1_700_000_400, refs: ['refs/heads/feature', 'tag: refs/tags/v1.0'], subject: 'Add greeting helper' },
  { hash: h(4), parents: [h(2)], author: 'Ann Lee', time: 1_700_000_300, refs: [], subject: 'Fix README typo' },
  { hash: h(2), parents: [h(1)], author: 'Ann Lee', time: 1_700_000_200, refs: [], subject: 'Add app entry point' },
  { hash: h(1), parents: [], author: 'Ann Lee', time: 1_700_000_100, refs: [], subject: 'Initial commit' },
];

// Staged (index) versions that differ from the working tree: these files show as changed.
const gitIndex = new Map<string, string>(
  gitRepo
    ? [
        [`${ROOT}/src/util.py`, 'def greet(name):\n    return "hi " + name\n'],
        [`${ROOT}/package.json`, '{\n  "name": "demo",\n  "version": "0.9.0"\n}\n'],
      ]
    : [],
);

function dirs(): Set<string> {
  const out = new Set<string>([ROOT]);
  for (const f of files.keys()) {
    let d = f.slice(0, f.lastIndexOf('/'));
    while (d.length >= ROOT.length) {
      out.add(d);
      d = d.slice(0, d.lastIndexOf('/'));
    }
  }
  return out;
}

function fail(kind: string, message: string): never {
  throw { kind, message };
}

function handle(cmd: string, a: Record<string, unknown>): unknown {
  calls.push(cmd);
  const path = typeof a.path === 'string' ? a.path : '';
  switch (cmd) {
    case 'app_info':
      return { version: 'e2e', platform: 'macos', arch: 'aarch64' };
    case 'close_workspace':
      projectTabs = projectTabs.filter((t) => t.label !== 'main');
      if (projectTabs.length && !projectTabs.some((t) => t.active)) projectTabs[0]!.active = true;
      return null;
    case 'project_tabs':
      return { tabs: projectTabs, me: 'main', claude: claudeTab };
    case 'project_tab_switch':
      opened.push({ cmd, ...a });
      projectTabs = projectTabs.map((t) => ({ ...t, active: t.label === a.label }));
      claudeTab = { ...claudeTab, active: false };
      return null;
    case 'claude_tab_open':
      opened.push({ cmd, ...a });
      claudeTab = { open: true, active: true, error: claudeTab.open ? claudeTab.error : claudeNet.offline ? CLAUDE_OFFLINE : null };
      return null;
    case 'claude_tab_close':
      opened.push({ cmd });
      claudeTab = { open: false, active: false, error: null };
      return null;
    case 'claude_tab_reload':
      opened.push({ cmd });
      claudeTab = { ...claudeTab, error: claudeNet.offline ? CLAUDE_OFFLINE : null };
      return null;
    case 'claude_tab_hide':
      opened.push({ cmd });
      claudeTab = { ...claudeTab, active: false };
      return null;
    case 'claude_tab_open_in_browser':
      opened.push({ cmd });
      return null;
    case 'claude_tab_cover':
      claudeCover.push(Boolean(a.covered));
      return null;
    case 'project_tab_close':
      opened.push({ cmd, ...a });
      if (a.label !== 'main') {
        const wasActive = projectTabs.find((t) => t.label === a.label)?.active;
        projectTabs = projectTabs.filter((t) => t.label !== a.label);
        if (wasActive && projectTabs[0]) projectTabs[0].active = true;
      }
      return null;
    case 'project_tab_move': {
      opened.push({ cmd, ...a });
      const from = projectTabs.findIndex((t) => t.label === a.label);
      const [tab] = projectTabs.splice(from, 1);
      if (tab) projectTabs.splice(Number(a.to), 0, tab);
      return null;
    }
    case 'project_page_sleep':
      return false;
    case 'project_show_self':
      claudeTab = { ...claudeTab, active: false };
      return null;
    case 'project_page_ready':
    case 'close_check_reply':
      return null;
    case 'mark_ready':
    case 'cancel_search':
    case 'remove_recent_project':
      return null;
    case 'kv_get':
    case 'kv_set':
      // As the backend (commands/settings.rs).
      if (!/^(settings|session|api|ai)\.[\w.-]+$/.test(String(a.key)) || String(a.key).length > 128) fail('InvalidPath', 'invalid key');
      return cmd === 'kv_set' ? (kv.set(String(a.key), String(a.value)), null) : (kv.get(String(a.key)) ?? null);
    case 'list_recent_projects':
      // `?recent`: two earlier projects, plus the demo folder itself (left out of the menu).
      return recentList
        ? [
            { id: 1, path: ROOT, name: 'demo', lastOpened: 3 },
            { id: 2, path: '/Users/me/code/backend-api', name: 'backend-api', lastOpened: 2 },
            { id: 3, path: '/Users/me/code/web-app', name: 'web-app', lastOpened: 1 },
          ]
        : [];
    case 'open_recent_project':
      opened.push({ cmd, ...a });
      if (a.newTab) {
        const p = { 1: ['demo', ROOT], 2: ['backend-api', '/Users/me/code/backend-api'], 3: ['web-app', '/Users/me/code/web-app'] }[Number(a.id)];
        if (p) openTab(p[0]!, p[1]!);
        return null;
      }
      openTab('demo', ROOT);
      return a.newWindow ? null : { id: Number(a.id), root: ROOT, name: 'demo' };
    case 'clone_repository':
      opened.push({ cmd, ...a });
      if (a.newTab) {
        openTab('repo', '/work/repo');
        return null;
      }
      openTab('demo', ROOT);
      return a.newWindow ? null : { id: 9, root: ROOT, name: 'demo' };
    case 'open_initial_folder':
      return null;
    case 'pick_workspace':
      // With a project open, the folder opens as a new project tab: this page keeps its project.
      if (a.newWindow) {
        newWindows++;
        return null;
      }
      if (a.newTab) {
        opened.push({ cmd, ...a });
        openTab('other-app', '/work/other-app');
        return null;
      }
      openTab('demo', ROOT);
      return { id: 1, root: ROOT, name: 'demo' };
    case 'list_dir': {
      if (!dirs().has(path)) fail('NotFound', path);
      const names = new Map<string, 'file' | 'dir'>();
      for (const d of dirs()) if (d !== path && d.slice(0, d.lastIndexOf('/')) === path) names.set(d.slice(path.length + 1), 'dir');
      for (const f of files.keys()) if (f.slice(0, f.lastIndexOf('/')) === path) names.set(f.slice(path.length + 1), 'file');
      return [...names]
        .sort(([an, ak], [bn, bk]) => (ak === bk ? an.localeCompare(bn) : ak === 'dir' ? -1 : 1))
        .map(([name, kind]) => ({ name, path: `${path}/${name}`, kind, isSymlink: false }));
    }
    case 'excel_read': {
      if (path.endsWith('old.xls')) fail('Unsupported', 'This is the old Excel format (.xls). Open it in Excel, Numbers or Google Sheets and save it as .xlsx.');
      if (path.endsWith('export.xls')) return null;
      return dev.excel ?? excelSheet((a.sheet as number | null) ?? 0);
    }
    case 'read_image_file': {
      if (!path.endsWith('.png')) fail('NotFound', path);
      const bin = atob(LOGO_PNG);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out.buffer;
    }
    case 'read_text_file': {
      const content = files.get(path) ?? fail('NotFound', path);
      return { path, content, mtimeMs: mtimes.get(path) ?? 0, size: content.length, readonly: false, lineEnding: 'lf', bom: false };
    }
    case 'write_text_file': {
      const content = String(a.content);
      files.set(path, content);
      const m = (mtimes.get(path) ?? 0) + 1000;
      mtimes.set(path, m);
      writes.push({ path, content });
      return { exists: true, isDir: false, mtimeMs: m, size: content.length };
    }
    case 'create_file': {
      const created = `${String(a.parent)}/${String(a.name)}`;
      if (files.has(created)) fail('AlreadyExists', created);
      files.set(created, '');
      mtimes.set(created, 1_700_000_000_000);
      return created;
    }
    case 'delete_path':
      for (const f of [...files.keys()]) if (f === path || f.startsWith(`${path}/`)) files.delete(f);
      return null;
    case 'stat_path':
      if (files.has(path)) return { exists: true, isDir: false, mtimeMs: mtimes.get(path) ?? 0, size: files.get(path)?.length ?? 0 };
      if (dirs().has(path)) return { exists: true, isDir: true, mtimeMs: 0, size: 0 };
      return { exists: false, isDir: false, mtimeMs: 0, size: 0 };
    case 'quick_open': {
      const q = String(a.query).toLowerCase();
      return [...files.keys()]
        .map((p) => ({ path: p, relPath: p.slice(ROOT.length + 1), score: 1, positions: [] }))
        .filter((i) => i.relPath.toLowerCase().includes(q))
        .slice(0, Number(a.limit) || 50);
    }
    case 'git_repos':
      if (manyRepos) return [...repoBranch].map(([name, branch]) => ({ root: `${ROOT}/${name}`, name, branch }));
      return gitRepo ? [{ root: ROOT, name: 'demo', branch: 'main' }] : [];
    case 'git_operation':
      opened.push({ cmd, ...a });
      return null;
    case 'git_status':
      if (gitHealth.fail) fail('Io', 'git status failed: index.lock exists');
      if (manyRepos) {
        const root = String(a.repo);
        const name = root.slice(ROOT.length + 1);
        const file = name === 'shop-backend' ? 'src/app.module.ts' : 'src/App.tsx';
        return {
          kind: 'repo',
          status: {
            repoRoot: root,
            branch: { head: repoBranch.get(name) ?? null, oid: h(5), upstream: 'origin/x', ahead: name === 'shop-backend' ? 2 : 0, behind: 0 },
            entries: [{ path: file, origPath: null, kind: 'ordinary', index: '.', worktree: 'M', submodule: false }],
            truncated: false,
            operation: null,
            elapsedMs: 1,
          },
        };
      }
      if (!gitRepo) return { kind: 'noRepo' };
      return {
        kind: 'repo',
        status: {
          repoRoot: ROOT,
          branch: { head: 'main', oid: bigGraph ? g(20) : h(5), upstream: 'origin/main', ahead: 0, behind: 0 },
          entries: [...gitIndex]
            .filter(([p, text]) => files.get(p) !== text)
            .map(([p]) => ({ path: p.slice(ROOT.length + 1), origPath: null, kind: 'ordinary', index: '.', worktree: 'M', submodule: false })),
          truncated: false,
          operation: null,
          elapsedMs: 1,
        },
      };
    case 'git_diff': {
      const abs = `${ROOT}/${String(a.path)}`;
      return {
        original: { text: gitIndex.get(abs) ?? files.get(abs) ?? '' },
        modified: { text: files.get(abs) ?? '' },
        originalLabel: 'Index',
        modifiedLabel: 'Working tree',
      };
    }
    case 'git_base': {
      const abs = `${a.repo ?? ROOT}/${String(a.path)}`;
      const text = gitIndex.get(abs) ?? files.get(abs);
      if (text === undefined || !gitRepo) return { kind: 'none' };
      const oid = `${text.length}:${text}`;
      return a.known === oid ? { kind: 'same' } : { kind: 'text', oid, text };
    }
    case 'git_apply_block': {
      opened.push({ cmd, ...a });
      const abs = `${a.repo ?? ROOT}/${String(a.path)}`;
      const b = a.block as { oldFrom: number; oldTo: number; oldLines: string[]; newLines: string[] };
      const lines = (gitIndex.get(abs) ?? '').split('\n');
      if (lines.slice(b.oldFrom, b.oldTo).join('\n') !== b.oldLines.join('\n')) fail('Git', 'The file changed since this was shown.');
      gitIndex.set(abs, [...lines.slice(0, b.oldFrom), ...b.newLines, ...lines.slice(b.oldTo)].join('\n'));
      return null;
    }
    case 'git_file_log': {
      const path = String(a.path);
      const commits = gitLog.slice(0, 6).map((c, i) => ({
        ...c,
        file: i === 4 ? { status: 'R', path, origPath: 'old/name.ts' } : { status: i === 5 ? 'A' : 'M', path, origPath: null },
      }));
      return { commits: commits.slice(Number(a.skip) || 0), hasMore: false };
    }
    case 'git_commit_diff': {
      const text = files.get(`${a.repo ?? ROOT}/${String(a.path)}`) ?? 'one\ntwo\n';
      return {
        original: { text: text.split('\n').slice(1).join('\n') },
        modified: { text },
        originalLabel: 'Before',
        modifiedLabel: String(a.hash).slice(0, 7),
      };
    }
    case 'terminal_find_file': {
      const abs = path.startsWith('/') ? path : `${ROOT}/${path}`;
      return files.has(abs) ? abs : null;
    }
    case 'git_blame_line':
      opened.push({ cmd, ...a });
      return { hash: h(3), author: 'Asha Patel', time: Math.floor(Date.now() / 1000) - 86_400 * 3, summary: 'Load the list in pages', path: a.path, origPath: a.path };
    case 'open_external':
      opened.push({ cmd, ...a });
      return null;
    case 'update_check':
      // `?update`: a newer version is published.
      return new URLSearchParams(location.search).has('update')
        ? { current: '0.1.0', latest: '0.2.0', newer: true, url: 'https://github.com/Ronak-25/devlight/releases/tag/v0.2.0', download: 'https://github.com/Ronak-25/devlight/releases/download/v0.2.0/DevLite_0.2.0_aarch64.dmg', installs: new URLSearchParams(location.search).get('update') === 'own' }
        : { current: '0.1.0', latest: null, newer: false, url: null, download: null, installs: false };
    case 'update_get': {
      const ch = a.onProgress as { onmessage?: (e: unknown) => void };
      ch.onmessage?.(40);
      return pause(300).then(() => null);
    }
    case 'update_restart':
      opened.push({ cmd });
      return null;
    case 'opened_files': {
      // `?given=/path`: the app was started by a double-click on a file.
      const given = opened.some((o) => o.cmd === cmd) ? null : new URLSearchParams(location.search).get('given');
      opened.push({ cmd });
      return given ? [given] : [];
    }
    case 'cli_install':
      return '/usr/local/bin/devlite';
    case 'port_shares':
      return { shares, canPublish: new URLSearchParams(location.search).has('tunnel') };
    case 'port_share': {
      const made = { port: a.port as number, public: a.public as boolean, url: a.public ? 'https://two-words.trycloudflare.com' : `http://192.168.1.20:5${a.port}` };
      shares.push(made);
      return made;
    }
    case 'port_unshare':
      shares = shares.filter((s) => s.port !== a.port || s.public !== a.public);
      return null;
    case 'page_zoom':
      opened.push({ cmd, ...a });
      return null;
    case 'app_place':
      return new URLSearchParams(location.search).has('fromdmg');
    case 'app_move':
      opened.push({ cmd });
      return null;
    case 'git_account':
      return { ...account };
    case 'git_account_choose':
      opened.push({ cmd, ...a });
      account.login = a.login as string | null;
      return { ...account };
    case 'git_identity':
      opened.push({ cmd, ...a });
      Object.assign(account, a.name ? { name: a.name, email: a.email, ownIdentity: true } : { name: 'Ann', email: 'ann@home.example', ownIdentity: false });
      return { ...account };
    case 'github_accounts':
      return [{ login: 'ann-home', active: true, canPush: false }, { login: 'ann-work', active: false, canPush: true }];
    case 'git_blame_file':
      return {
        commits: [3, 5].map((n, i) => ({ hash: h(n), author: ['Asha Patel', 'Ravi Kumar'][i], time: Math.floor(Date.now() / 1000) - 86_400 * (i * 90 + 3), summary: ['Load the list in pages', 'First version'][i], path: a.path, origPath: a.path })),
        lines: (files.get(`${ROOT}/${String(a.path)}`) ?? '').split('\n').map((_, i) => (i % 5 < 2 ? 1 : 0)),
      };
    case 'git_search_log': {
      const w = String(a.words).toLowerCase();
      return { commits: gitLog.filter((c) => c.subject.toLowerCase().includes(w) || c.author.toLowerCase().includes(w) || c.hash.startsWith(w)), hasMore: false };
    }
    case 'ports_list':
      return ports;
    case 'port_stop':
      opened.push({ cmd, ...a });
      if (!a.force && a.pid === 412) return false; // one that does not want to stop
      ports = ports.filter((p) => p.pid !== a.pid);
      return true;
    case 'image_save':
      opened.push({ cmd, ...a });
      return 'images/notes-1.png';
    case 'image_fetch':
      opened.push({ cmd, ...a });
      return String(a.url).includes('gone') ? fail('Http', 'The picture could not be loaded: HTTP 404') : 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    case 'save_text_as':
    case 'pdf_choose':
      opened.push({ cmd, ...a });
      return `/Users/me/Desktop/${String(a.name)}`;
    case 'pdf_write':
      opened.push({ cmd, html: document.querySelector('.print-page')?.innerHTML ?? '' });
      return null;
    case 'db_list':
      return { connections: dbConnections, connected: [] };
    case 'db_tools':
      return { mongosh: null };
    case 'db_connect':
      return { serverVersion: '3.46', elapsedMs: 1 };
    case 'db_query': {
      opened.push({ cmd, ...a });
      const script = String(a.script);
      const set = (columns: string[], rows: (string | null)[][]) => ({ columns, rows, totalRows: rows.length, truncated: false, affected: null, message: null });
      const result = script.includes('sqlite_master')
        ? set(['s', 'name', 'type'], [['', 'orders', 'table'], ['', 'users', 'table'], ['', 'recent_orders', 'view']])
        : script.includes('pragma_table_info')
          ? set(['name', 'type'], [['id', 'INTEGER'], ['email', 'TEXT']])
          : set(['id', 'email'], [['1', 'asha@example.com'], ['2', null]]);
      return pause(10).then(() => ({ results: [result], error: null, cancelled: false, timedOut: false, disconnected: false, elapsedMs: 4 }));
    }
    case 'git_branches':
      return [
        { name: 'main', remote: false, oid: h(5), upstream: 'origin/main', current: true, committedUnix: 3 },
        { name: 'develop', remote: false, oid: h(6), upstream: null, current: false, committedUnix: 2 },
        { name: 'origin/main', remote: true, oid: h(5), upstream: null, current: false, committedUnix: 3 },
        { name: 'origin/release', remote: true, oid: h(7), upstream: null, current: false, committedUnix: 1 },
      ];
    case 'git_tags':
      return ['v2.0.0', 'v1.0.0'];
    // API Testing: echoes the request back as JSON. Special paths: `/slow` never answers (until
    // cancelled), `/down` fails like an unreachable server, `/missing` 404, `/boom` 500,
    // `/moved` 301, `/html` a page, `/image` a PNG, `/binary` a zip, `/huge` a cut-off body.
    case 'http_send': {
      const r = a.request as { url: string; method: string; headers: [string, string][]; body: unknown };
      opened.push({ cmd, request: r });
      const u = r.url;
      if (u.includes('/slow')) return new Promise(() => undefined);
      if (u.includes('/down')) fail('Http', `Could not connect to ${u}. Is the server running?`);
      const reply = (status: number, statusText: string, type: string, body: string, extra: Record<string, unknown> = {}) => ({
        status,
        statusText,
        headers: [['content-type', type], ['x-request-id', 'abc123']],
        body,
        encoding: 'text',
        size: body.length,
        truncated: false,
        timeMs: 42,
        ...extra,
      });
      if (u.includes('/html')) return reply(200, 'OK', 'text/html', '<h1>Hello page</h1>');
      if (u.includes('/image'))
        return reply(200, 'OK', 'image/png', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', {
          encoding: 'base64',
          size: 68,
        });
      if (u.includes('/binary')) return reply(200, 'OK', 'application/zip', '', { encoding: 'binary', size: 2048 });
      if (u.includes('/huge')) return reply(200, 'OK', 'text/plain', 'x'.repeat(1000), { size: 10 * 1024 * 1024, truncated: true });
      if (u.includes('/moved')) return reply(301, 'Moved Permanently', 'text/plain', 'see /new');
      if (u.includes('/boom')) return reply(500, 'Internal Server Error', 'application/json', '{"error":"boom"}');
      const body = JSON.stringify({ method: r.method, url: u, headers: Object.fromEntries(r.headers), body: r.body });
      return u.includes('/missing')
        ? reply(404, 'Not Found', 'application/json; charset=utf-8', body)
        : reply(200, 'OK', 'application/json; charset=utf-8', body);
    }
    case 'http_cancel':
      opened.push({ cmd, ...a });
      return null;
    case 'http_pick_file':
      return '/work/demo/assets/logo.png';
    case 'git_checkout':
      opened.push({ cmd, ...a });
      if (manyRepos) repoBranch.set(String(a.repo).slice(ROOT.length + 1), String(a.name).replace('origin/', ''));
      // A plain switch to `develop` is blocked by local changes, as git would refuse it.
      if (a.name === 'develop' && !a.mode)
        fail('Git', 'error: Your local changes to the following files would be overwritten by checkout:\n\tREADME.md');
      return null;
    case 'git_create_branch':
      opened.push({ cmd, ...a });
      return null;
    case 'git_discard':
      for (const rel of a.paths as string[]) {
        const abs = `${ROOT}/${rel}`;
        const text = gitIndex.get(abs);
        if (text !== undefined) files.set(abs, text);
      }
      return null;
    case 'git_log': {
      const skip = Number(a.skip) || 0;
      const limit = Number(a.limit) || 300;
      return { commits: gitLog.slice(skip, skip + limit), hasMore: skip + limit < gitLog.length };
    }
    case 'git_commit_details': {
      const c = gitLog.find((x) => x.hash.startsWith(String(a.hash)));
      if (!c) fail('git', 'unknown commit');
      return {
        hash: c.hash, parents: c.parents, author: c.author, authorEmail: 'dev@example.invalid', authorTime: c.time,
        committer: c.author, commitTime: c.time, message: `${c.subject}\n\nMore detail.`,
        files: [{ status: 'M', path: 'src/app.ts', origPath: null }, { status: 'D', path: 'old.txt', origPath: null }],
        truncated: false,
      };
    }
    case 'task_list':
      return [];
    case 'runtime_list':
      return { runtimes: [], scannedMs: 0 };
    case 'resources_snapshot': {
      const proc = (pid: number, name: string, mb: number) => ({ pid, name, footprintBytes: mb * 1048576, cpuPercent: 0.5 });
      const entry = (kind: string, id: number | null, label: string, detail: string, ps: ReturnType<typeof proc>[], idle = false) => ({
        kind, id, label, detail, processes: ps, idle,
        footprintBytes: ps.reduce((n, x) => n + x.footprintBytes, 0),
        cpuPercent: ps.length ? ps.length * 0.5 : null,
      });
      const entries = [
        entry('app', null, 'DevLite', 'devlite', [proc(100, 'devlite', 28)]),
        entry('webView', null, 'WebKit WebContent', 'com.apple.WebKit.WebContent', [proc(101, 'com.apple.WebKit.WebContent', 44)]),
        entry('languageServer', 7, 'typescript (demo)', 'node → tsserver', [proc(130, 'node', 60), proc(131, 'tsserver', 140)], true),
        entry('database', 3, 'Database connection 3', 'in-process', []),
      ];
      return {
        supported: true, webviewAttributed: true, entries, sampleMs: 4,
        totalFootprintBytes: entries.reduce((n, e) => n + e.footprintBytes, 0), totalCpuPercent: 2,
      };
    }
    case 'lsp_stop':
      return null;
    case 'terminal_create':
      terminals += 1;
      dev.said.push(a.suggest);
      // What the shell prints: tests send it with `__e2eTerminals[n].onmessage(bytes)`.
      ((window as unknown as { __e2eTerminals?: unknown[] }).__e2eTerminals ??= []).push(a.onData);
      return terminals;
    case 'terminal_write':
      dev.typed.push({ id: a.id, data: String(a.data) });
      return null;
    case 'terminal_watch':
      return null;
    case 'terminal_resize':
    case 'terminal_close':
      return null;
    case 'terminal_history':
      return ['git status', 'npm run dev', 'git commit -m "Fix rounding of order totals"', 'git push', 'git switch main', 'npm test'];
    case 'reveal_path':
      dev.shown.push(path);
      return null;
    case 'terminal_busy':
      return false;
    case 'format_prettier':
      // The demo project has no Prettier of its own.
      return null;
    case 'lsp_resolve':
      // No language server in the harness: the editor works without one.
      return { serverId: null, root: null, available: false, reason: null, initializationOptions: null, configFile: '/e2e/language_servers.json' };
    case 'search_text': {
      // Plain substring search over the mock files; results and the end arrive on the channel.
      const ch = a.onEvent as { onmessage?: (e: unknown) => void };
      const q = String((a.options as { query: string }).query);
      const items = [...files.entries()].flatMap(([path, text]) =>
        text.split('\n').flatMap((line, i) => {
          const c = (a.options as { regex?: boolean }).regex ? line.search(new RegExp(q)) : line.indexOf(q);
          return c < 0 ? [] : [{ path, relPath: path.slice(ROOT.length + 1), line: i + 1, column: c, length: q.length, preview: line, previewOffset: c }];
        }),
      );
      setTimeout(() => {
        ch.onmessage?.({ type: 'matches', items });
        ch.onmessage?.({ type: 'done', filesSearched: files.size, matches: items.length, truncated: false, cancelled: false, error: null });
      }, 10);
      return null;
    }
    case 'markdown_render': {
      // A test (or screenshot) can hand in HTML from the real renderer.
      const given = (window as unknown as { __e2eMarkdownHtml?: unknown }).__e2eMarkdownHtml;
      if (typeof given === 'string') return { html: given, renderMs: 1 };
      const page = (window as unknown as { __e2eMarkdownPages?: Map<string, string> }).__e2eMarkdownPages?.get(String(a.text));
      if (page !== undefined) return { html: page, renderMs: 1 };
      // Enough Markdown for smoke tests: headings and paragraphs, escaped.
      const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const html = String(a.text)
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => {
          const h = /^(#{1,6})\s+(.*)$/.exec(l);
          return h ? `<h${h[1]?.length}>${esc(h[2] ?? '')}</h${h[1]?.length}>` : `<p>${esc(l)}</p>`;
        })
        .join('');
      return { html, renderMs: 1 };
    }
    // ---- Claude (mocked; the real requests run in the Rust backend) ----
    case 'ai_status':
      return { credential: ai.credential, models: aiModels };
    case 'ai_set_key': {
      const key = String(a.key).trim();
      if (!key.startsWith('sk-ant-')) fail('Ai', 'That is not a Claude API key. Keys start with sk-ant-.');
      ai.credential = 'key';
      return { credential: 'key', models: aiModels };
    }
    case 'ai_clear_key':
      ai.credential = 'none';
      return { credential: 'none', models: aiModels };
    case 'ai_cancel':
      ai.cancelled.add(String(a.id));
      ai.decisions.get(String(a.id))?.(false);
      return null;
    case 'ai_decide': {
      const decide = ai.decisions.get(`${String(a.id)} ${String(a.toolId)}`);
      decide?.(Boolean(a.approved));
      return null;
    }
    case 'ai_chat':
      return mockChat(a.request as AiRequest, a.onEvent as { onmessage?: (e: unknown) => void });
    case 'ai_edit': {
      const r = a.request as { id: string; instruction: string; selection: string };
      ai.requests.push({ kind: 'edit', ...r });
      // "Apply" sends the code block in the instruction: the file becomes that block.
      const block = /```\n([\s\S]*?)\n```/.exec(r.instruction);
      if (block) return `${block[1]}\n`;
      return `// ${r.instruction}\n${r.selection}`;
    }
    case 'ai_complete':
      ai.requests.push({ kind: 'complete', ...(a.request as Record<string, unknown>) });
      return 'subtract(a, b);';
    // The top bar asks whether the window is in full screen (it never is here).
    case 'plugin:window|is_fullscreen':
      return false;
    case 'history_list':
      return [1, 7, 60, 1500].map((min, i) => ({ id: Date.now() - min * 60_000, size: 900 - i * 120 }));
    case 'history_read':
      return `// kept version\n${(files.get(String(a.path)) ?? '').split('\n').slice(0, -4).join('\n')}\n`;
    case 'draft_set':
      dev.drafts.push({ path: a.path, content: a.content });
      return null;
    case 'draft_list':
      return dev.restore;
    case 'editor_rules':
      return dev.rules;
    case 'test_run': {
      const path = String(a.path);
      dev.runs.push({ ...a });
      const assertionResults = [
        { ancestorTitles: ['orders'], title: 'adds up', status: 'passed', duration: 2.1 },
        { ancestorTitles: ['orders'], title: 'finds none', status: 'failed', duration: 5, failureMessages: [`AssertionError: expected 3 to be 0\n\nExpected: 0\nReceived: 3\n    at ${path}:10:21`] },
        { ancestorTitles: [], title: 'later', status: 'pending' },
      ].filter((t) => !a.name || [...t.ancestorTitles, t.title].join(' ').startsWith(String(a.name)));
      return pause(400).then(() => ({ runner: 'vitest', command: `vitest run ${path}`, cwd: ROOT, code: 1, report: JSON.stringify({ testResults: [{ name: path, assertionResults }] }), output: ' ❯ orders.test.ts (3 tests | 1 failed)\n' }));
    }
    case 'test_stop':
      return null;
    case 'debug_start':
      dev.debug = a.onMessage as { onmessage?: (m: string) => void };
      return 1;
    case 'debug_send': {
      const m = JSON.parse(String(a.message)) as { seq: number; command: string; arguments: Record<string, unknown> };
      dev.sent.push(m);
      const say = (x: object): void => dev.debug?.onmessage?.(JSON.stringify(x));
      const event = (name: string, body: object): void => say({ type: 'event', event: name, body });
      const at = files.has(`${ROOT}/src/orders.ts`) ? `${ROOT}/src/orders.ts` : `${ROOT}/src/app.ts`;
      const body =
        m.command === 'threads'
          ? { threads: [{ id: 1, name: 'Main' }] }
          : m.command === 'stackTrace'
            ? { stackFrames: [{ id: 1, name: 'loadOrders', line: 12, column: 3, source: { path: at } }, { id: 2, name: 'main', line: 2, column: 1, source: { path: `${ROOT}/src/app.ts` } }, { id: 3, name: 'processTicksAndRejections', line: 105, column: 5 }] }
            : m.command === 'scopes'
              ? { scopes: [{ name: 'Local', variablesReference: 10 }, { name: 'Module', variablesReference: 11 }] }
              : m.command === 'variables'
                ? { variables: m.arguments.variablesReference === 12 ? [{ name: 'items', value: '(3) [{…}, {…}, {…}]', variablesReference: 0 }] : [{ name: 'page', value: '2', type: 'number', variablesReference: 0 }, { name: 'res', value: "{items: Array(3), next: '/orders?page=3'}", type: 'object', variablesReference: 12 }] }
                : m.command === 'evaluate'
                  ? { result: `<${String(m.arguments.expression)}>`, variablesReference: 0 }
                  : {};
      say({ type: 'response', request_seq: m.seq, success: true, body });
      if (m.command === 'launch') event('initialized', {});
      if (m.command === 'configurationDone' || m.command === 'next') {
        event('output', { category: 'stdout', output: 'Loading orders…\n' });
        event('stopped', { reason: m.command === 'next' ? 'step' : 'breakpoint', threadId: 1 });
      }
      return null;
    }
    case 'debug_stop':
      return null;
    case 'github_list':
      return {
        kind: 'list',
        defaultBranch: 'develop',
        items: [
          { number: 214, title: 'Show the order total in the list', author: 'kishan', head: 'feature/order-total', base: 'develop', draft: false, url: 'https://github.com/x/y/pull/214', updatedAt: '2026-12-26T10:00:00Z', review: 'approved', checks: 'passed' },
          { number: 209, title: 'Load pages of orders one after the other so that the server is asked less often', author: 'ronak', head: 'fix/pages', base: 'develop', draft: true, url: 'https://github.com/x/y/pull/209', updatedAt: '2026-12-20T10:00:00Z', review: 'changes', checks: 'failed' },
          { number: 201, title: 'Newer packages', author: 'bot', head: 'packages', base: 'develop', draft: false, url: 'https://github.com/x/y/pull/201', updatedAt: '2026-12-02T10:00:00Z', review: 'waiting', checks: 'running' },
        ],
      };
    case 'github_create':
      dev.created.push({ ...a });
      return 'https://github.com/x/y/pull/215';
    case 'github_checkout':
      dev.created.push({ ...a });
      return null;
    case 'claude_code_info':
      return {
        installed: !new URLSearchParams(location.search).has('noclaude'),
        chats: [
          { id: 'c1', title: 'Make the list of orders load faster', timeMs: Date.now() - 5 * 60_000 },
          { id: 'c2', title: 'Why does the login test fail on the second run, and only on the build server?', timeMs: Date.now() - 26 * 3_600_000 },
        ],
      };
    case 'claude_code_start':
      dev.code.push({ resume: a.resume, chat: a.chat, remote: a.remote, prompt: a.prompt });
      ((window as unknown as { __e2eTerminals?: unknown[] }).__e2eTerminals ??= []).push(a.onData);
      return ++terminals;
    case 'notify_user':
      dev.told.push({ ...a });
      return true;
    case 'claude_changes_list':
      return dev.changes;
    case 'claude_changes_before': {
      const c = dev.changes.find((x) => x.path === a.path);
      const text = files.get(String(a.path)) ?? '';
      return c?.before === 'text' ? { kind: 'text', text: c.text ?? text.replace('PAGE = 50', 'PAGE = 20').replace(/\n  get size[\s\S]*?\n  }\n/, '\n') } : { kind: c?.before ?? 'new' };
    }
    case 'claude_changes_settle': {
      dev.settled.push({ ...a });
      const c = dev.changes.find((x) => x.path === a.path);
      if (c && a.before !== null) c.text = a.before;
      else dev.changes = dev.changes.filter((x) => x !== c);
      return null;
    }
    case 'ai_commit_message':
      ai.requests.push({ ...a });
      return pause(400).then(() => (ai.cancelled.has(String(a.id)) ? null : 'Load more orders on each page\n\nThe server is asked less often.'));
    default:
      unknown.add(cmd);
      return fail('Unsupported', `e2e mock: ${cmd} is not mocked`);
  }
}

let shares: { port: number; public: boolean; url: string }[] = [];
const account: { github: string | null; login: string | null; name: string; email: string; ownIdentity: boolean } = { github: 'acme/shop', login: null, name: 'Ann', email: 'ann@home.example', ownIdentity: false };
let ports = [
  { port: 3000, pid: 411, name: 'node', command: 'node server.js', folder: '/Users/me/code/shop', system: false },
  { port: 5000, pid: 90, name: 'ControlCenter', command: 'ControlCenter', folder: null, system: true },
  { port: 5173, pid: 412, name: 'node', command: 'vite', folder: '/Users/me/code/web', system: false },
];
const dbConnections = [
  { id: 1, name: 'Shop', kind: 'sqlite', host: '', port: null, user: '', database: '', path: '/Users/me/shop.db', options: '', tls: 'disable', readOnly: false, hasPassword: false },
];

interface AiRequest {
  id: string;
  mode: 'ask' | 'agent';
  messages: { role: string; text: string }[];
  attached: { label: string; text: string }[];
}

/** Claude's reply to a chat message, streamed on the channel like the backend does. */
async function mockChat(r: AiRequest, ch: { onmessage?: (e: unknown) => void }): Promise<null> {
  ai.requests.push({ kind: 'chat', ...r });
  const emit = (e: unknown) => ch.onmessage?.(e);
  const question = r.messages[r.messages.length - 1]?.text ?? '';
  const stopped = () => ai.cancelled.has(r.id);
  if (question.includes('slow')) {
    for (let i = 0; i < 200 && !stopped(); i++) {
      emit({ type: 'text', delta: 'word ' });
      await pause(20);
    }
    emit({ type: 'done', stop: stopped() ? 'cancelled' : 'endTurn' });
    return null;
  }
  if (r.mode === 'agent') {
    const path = `${ROOT}/src/app.ts`;
    const before = files.get(path) ?? '';
    const after = before.replace('a + b', 'a + b + 0');
    emit({ type: 'thinking', delta: 'I will edit app.ts.' });
    emit({ type: 'toolCall', id: 'tool-1', name: 'edit_file', summary: 'Edit src/app.ts', approval: { kind: 'edit', path: 'src/app.ts', before, after } });
    const approved = await new Promise<boolean>((resolve) => ai.decisions.set(`${r.id} tool-1`, resolve));
    ai.decisions.delete(`${r.id} tool-1`);
    if (approved) {
      files.set(path, after);
      writes.push({ path, content: after });
    }
    emit({ type: 'toolResult', id: 'tool-1', ok: approved, summary: approved ? 'Edited src/app.ts' : 'The user declined this.' });
    emit({ type: 'text', delta: approved ? 'Done: `add` now adds zero.' : 'OK, I left it unchanged.' });
    emit({ type: 'done', stop: 'endTurn' });
    return null;
  }
  const reply = [
    'Here is a version with **subtraction**:\n\n',
    '`src/app.ts`\n```ts\nexport function sub(a: number, b: number): number {\n',
    '  return a - b;\n}\n```\n',
    'It returns the difference.',
  ];
  for (const delta of reply) {
    await pause(15);
    emit({ type: 'text', delta });
  }
  emit({ type: 'usage', inputTokens: 120, outputTokens: 40, cacheReadTokens: 0 });
  emit({ type: 'done', stop: 'endTurn' });
  return null;
}

(globalThis as { isTauri?: boolean }).isTauri = true;
mockWindows('main');
mockIPC((cmd, payload) => handle(cmd, (payload ?? {}) as Record<string, unknown>), { shouldMockEvents: true });
(window as unknown as { __e2e: unknown }).__e2e = { dev, calls, writes, files, gitIndex, unknown, kv, git: gitHealth, opened, ai, claudeNet, claudeCover, get newWindows() { return newWindows; } };

await import('../src/main');
