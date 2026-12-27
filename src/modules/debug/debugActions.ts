/** One debugging session at a time: starting, stepping, and reading values. Loaded when first used. */
import { debugService } from '../../services/dev';
import { fsService } from '../../services/fs';
import { toIpcError } from '../../services/ipc';
import { askChoice } from '../../stores/dialog';
import { useLayoutStore } from '../../stores/layout';
import { notify } from '../../stores/notify';
import { setBottomView } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';
import type { DebugEndPayload, DebugKind } from '../../types/ipc';
import { baseName } from '../../utils/path';
import { docs } from '../editor/registry';
import { openFile, saveDoc, updateDocPanes } from '../editor/editorActions';
import { useEditorStore } from '../editor/editorStore';
import { setStopped } from '../editor/runMarks';
import type { TestMark } from '../testing/findTests';
import { setHoverValue } from './hover';
import { loadBreakpoints, useBreakpoints, type Breakpoint } from './breakpoints';
import { DapClient } from './dapClient';
import { FRESH, say, useDebugStore, type Frame, type Scope, type Variable } from './debugStore';
import { fillIn, isFor, kindOf, readLaunchJson, type LaunchConfig } from './launchConfig';

interface Session {
  id: number;
  kind: DebugKind;
  dap: DapClient;
  /** Breakpoints were sent; changes go too. */
  ready: boolean;
  stop: () => void;
  again: LaunchConfig;
}
let session: Session | null = null;
/** Goes up with every start and stop: answers for an older one are dropped. */
let turn = 0;
let stoppedIn: string | null = null;

const root = (): string => useWorkspaceStore.getState().current?.root ?? '';
const message = (e: unknown): string => (e instanceof Error ? e.message : toIpcError(e).message);

export function showDebug(): void {
  setBottomView('debug');
  if (!useLayoutStore.getState().visible.bottom) useLayoutStore.getState().toggle('bottom');
}

export async function loadConfigs(): Promise<void> {
  const at = root();
  if (!at) return;
  const text = await fsService.read(`${at}/.vscode/launch.json`).then((f) => f.content, () => null);
  if (root() !== at) return;
  const configs = text === null ? [] : readLaunchJson(text);
  useDebugStore.setState((s) => ({ configs, picked: configs.some((c) => c.name === s.picked) ? s.picked : null }));
}

// ---- what to run ------------------------------------------------------------------------------------

const active = (): string | null => {
  const s = useEditorStore.getState();
  return s.panes[s.focused]?.active ?? null;
};

/** The open file as something to debug. Null when it is none, or the user picks nothing. */
async function forFile(path: string): Promise<LaunchConfig | null> {
  const kind = kindOf(useEditorStore.getState().meta[path]?.languageId);
  const name = baseName(path);
  if (!kind) {
    notify('Open a JavaScript, TypeScript, Python or Rust file to debug it.');
    return null;
  }
  if (kind !== 'lldb') return { name, kind, request: 'launch', args: { program: path, cwd: root() } };
  say('note', 'Building…\n');
  const programs = await debugService.build(path);
  let program = programs[0];
  if (programs.length > 1) {
    const id = await askChoice({ title: 'Which program?', choices: [{ id: 'cancel', label: 'Cancel' }, ...programs.slice(0, 6).map((p, i) => ({ id: String(i), label: p.name, primary: i === 0 }))] });
    program = id === null || id === 'cancel' ? undefined : programs[Number(id)];
    if (!program) return null;
  }
  if (!program) throw new Error('This package builds no program to run, only a library.');
  return { name: program.name, kind, request: 'launch', args: { program: program.path, cwd: root() } };
}

/** Whether one test can be debugged: Python's, and those of Node's own runner. */
export function canDebugTest(path: string): boolean {
  if (path.endsWith('.py')) return true;
  const text = docs.get(path)?.latest.doc;
  return /\.[cm]?[jt]s$/.test(path) && text !== undefined && text.sliceString(0, 5000).includes('node:test');
}

export function debugTest(path: string, mark: TestMark): Promise<void> {
  const cwd = root();
  return begin(async () =>
    path.endsWith('.py')
      ? { name: mark.name, kind: 'python', request: 'launch', args: { module: 'pytest', args: [`${path}::${mark.name.replaceAll(' ', '::')}`, '-q', '-p', 'no:cacheprovider'], cwd } }
      : { name: mark.name, kind: 'node', request: 'launch', args: { program: path, cwd, runtimeArgs: [`--test-name-pattern=^${mark.name.replace(/[\\.+*?()|[\]{}^$/]/g, '\\$&')}${mark.group ? '' : '$'}`] } },
  );
}

/** F5: starts, or goes on from where it stopped. */
export async function startOrContinue(): Promise<void> {
  const { status } = useDebugStore.getState();
  if (status === 'stopped') return step('continue');
  if (status !== 'idle') return;
  const { configs, picked } = useDebugStore.getState();
  const config = configs.find((c) => c.name === picked);
  const file = active();
  if (!config && !file) {
    notify('Open the file to debug first.');
    return;
  }
  await begin(async () => (config ? { ...config, args: fillIn({ cwd: root(), ...config.args }, root(), file) } : forFile(file!)));
}

export async function restart(): Promise<void> {
  const again = session?.again;
  if (!again) return;
  await stop();
  await begin(() => Promise.resolve(again));
}

// ---- the session ------------------------------------------------------------------------------------

async function begin(what: () => Promise<LaunchConfig | null>): Promise<void> {
  if (useDebugStore.getState().status !== 'idle') return;
  const mine = ++turn;
  useDebugStore.setState({ ...FRESH, threads: [], frames: [], scopes: [], status: 'starting', console: [] });
  showDebug();
  const current = (): boolean => mine === turn;
  try {
    const file = active();
    if (file && docs.has(file)) await saveDoc(file);
    await loadBreakpoints();
    const config = await what();
    if (!current()) return;
    if (!config) return end();
    useDebugStore.setState({ name: config.name });
    await connect(config, current);
  } catch (e) {
    if (!current()) return;
    say('err', `${message(e)}\n`);
    end();
  }
}

async function connect(config: LaunchConfig, current: () => boolean): Promise<void> {
  // What it says before its number is known waits.
  const early: string[] = [];
  let dap: DapClient | null = null;
  const id = await debugService.start(config.kind, (json) => {
    if (dap) dap.receive(json);
    else early.push(json);
  });
  if (!current()) {
    void debugService.stop().catch(() => undefined);
    return;
  }
  let ready: () => void = () => undefined;
  const initialized = new Promise<void>((resolve) => (ready = resolve));
  dap = new DapClient(
    (json) => debugService.send(id, json),
    (event, body) => {
      if (event === 'initialized') ready();
      else if (current()) onEvent(event, body);
    },
  );
  const client = dap;
  const unsub = useBreakpoints.subscribe((s, prev) => {
    if (!session?.ready) return;
    for (const path of new Set([...Object.keys(s.files), ...Object.keys(prev.files)])) {
      if (s.files[path] !== prev.files[path]) void sendBreakpoints(client, config.kind, path, s.files[path] ?? []);
    }
  });
  session = { id, kind: config.kind, dap: client, ready: false, stop: unsub, again: config };
  for (const json of early) client.receive(json);
  await client.request('initialize', { clientID: 'devlite', adapterID: config.kind, linesStartAt1: true, columnsStartAt1: true, pathFormat: 'path', supportsVariableType: true });
  const args: Record<string, unknown> = { ...config.args };
  if (config.kind === 'python') Object.assign(args, { console: 'internalConsole', justMyCode: args['justMyCode'] ?? true });
  // Its answer can come after everything below is done.
  const launched = client.request(config.request, args);
  await Promise.race([initialized, launched.then(() => initialized)]);
  if (!current()) return;
  for (const [path, list] of Object.entries(useBreakpoints.getState().files)) await sendBreakpoints(client, config.kind, path, list);
  if (!current()) return;
  if (session) session.ready = true;
  await sendErrors(client, config.kind);
  await client.request('configurationDone');
  await launched;
  if (current() && useDebugStore.getState().status === 'starting') useDebugStore.setState({ status: 'running' });
  setHoverValue(hoverValue);
}

const sendErrors = (dap: DapClient, kind: DebugKind): Promise<unknown> => {
  const all = useDebugStore.getState().allErrors;
  const filters = kind === 'node' ? [all ? 'all' : 'uncaught'] : kind === 'python' ? (all ? ['raised', 'uncaught'] : ['uncaught']) : [];
  return dap.request('setExceptionBreakpoints', { filters }).catch(() => undefined);
};

export function setAllErrors(allErrors: boolean): void {
  useDebugStore.setState({ allErrors });
  if (session?.ready) void sendErrors(session.dap, session.kind);
}

async function sendBreakpoints(dap: DapClient, kind: DebugKind, path: string, list: readonly Breakpoint[]): Promise<void> {
  if (!isFor(kind, path)) return;
  await dap
    .request('setBreakpoints', {
      source: { path, name: baseName(path) },
      breakpoints: list.map((b) => ({ line: b.line, ...(b.condition ? { condition: b.condition } : {}), ...(b.log ? { logMessage: b.log } : {}) })),
    })
    .catch((e: unknown) => say('note', `Breakpoints in ${baseName(path)}: ${message(e)}\n`));
}

const REASONS: Readonly<Record<string, string>> = { breakpoint: 'at a breakpoint', step: 'after a step', pause: 'paused', entry: 'at the start', exception: 'on an error' };

function onEvent(event: string, body: unknown): void {
  if (event === 'output') {
    const { category, output } = body as { category?: string; output: string };
    if (category !== 'telemetry') say(category === 'stderr' ? 'err' : category === 'stdout' ? 'out' : 'note', output);
  } else if (event === 'stopped') {
    const b = body as { reason: string; threadId?: number; text?: string; description?: string };
    void onStopped(b.threadId ?? null, REASONS[b.reason] ?? b.description ?? b.reason, b.reason === 'exception' ? (b.text ?? b.description ?? '') : '');
  } else if (event === 'continued') resumed();
  else if (event === 'exited') say('note', `Ended with code ${(body as { exitCode?: number }).exitCode ?? 0}.\n`);
  else if (event === 'terminated') void stop();
}

async function onStopped(thread: number | null, reason: string, text: string): Promise<void> {
  const s = session;
  if (!s) return;
  const stops = useDebugStore.getState().stops + 1;
  useDebugStore.setState({ status: 'stopped', reason, stops });
  if (text) say('err', `${text}\n`);
  const still = (): boolean => session === s && useDebugStore.getState().stops === stops;
  try {
    const { threads } = await s.dap.request<{ threads: { id: number; name: string }[] }>('threads');
    if (!still()) return;
    const id = thread ?? threads[0]?.id ?? null;
    useDebugStore.setState({ threads, thread: id });
    if (id !== null) await selectThread(id);
  } catch (e) {
    if (still()) say('note', `${message(e)}\n`);
  }
}

export async function selectThread(id: number): Promise<void> {
  const s = session;
  if (!s) return;
  const { stops } = useDebugStore.getState();
  type Raw = { id: number; name: string; line: number; column: number; source?: { path?: string } };
  const { stackFrames } = await s.dap.request<{ stackFrames: Raw[] }>('stackTrace', { threadId: id, startFrame: 0, levels: 100 });
  if (session !== s || useDebugStore.getState().stops !== stops) return;
  const frames = stackFrames.map((f): Frame => ({ id: f.id, name: f.name, path: f.source?.path ?? null, line: f.line, column: f.column }));
  useDebugStore.setState({ thread: id, frames, frame: null, scopes: [] });
  // The user's own code first: not inside a library's.
  const at = root();
  const own = frames.find((f) => f.path?.startsWith(`${at}/`) && !f.path.includes('/node_modules/')) ?? frames.find((f) => f.path) ?? frames[0];
  if (own) await selectFrame(own);
}

export async function selectFrame(f: Frame): Promise<void> {
  const s = session;
  if (!s) return;
  const { stops } = useDebugStore.getState();
  const still = (): boolean => session === s && useDebugStore.getState().stops === stops && useDebugStore.getState().frame === f.id;
  useDebugStore.setState({ frame: f.id, scopes: [] });
  const scopes = s.dap.request<{ scopes: Scope[] }>('scopes', { frameId: f.id }).then(
    (r) => still() && useDebugStore.setState({ scopes: r.scopes }),
    () => undefined,
  );
  if (f.path && (await fsService.stat(f.path).catch(() => null))?.exists && still()) {
    await openFile(f.path, { line: f.line, focus: false });
    if (still()) highlight(f.path, f.line);
  }
  await scopes;
}

/** Marks the line it stopped at, and takes the mark off the one before. */
function highlight(path: string | null, line = 0): void {
  if (stoppedIn && stoppedIn !== path) updateDocPanes(stoppedIn, () => ({ effects: setStopped.of(null) }));
  if (path) updateDocPanes(path, () => ({ effects: setStopped.of(line) }));
  stoppedIn = path;
}

function resumed(): void {
  if (useDebugStore.getState().status !== 'stopped') return;
  highlight(null);
  useDebugStore.setState((s) => ({ status: 'running', reason: '', frames: [], frame: null, scopes: [], stops: s.stops + 1 }));
}

export async function step(how: 'continue' | 'next' | 'stepIn' | 'stepOut'): Promise<void> {
  const { status, thread } = useDebugStore.getState();
  if (!session || status !== 'stopped') return;
  const { dap } = session;
  resumed();
  await dap.request(how, { threadId: thread ?? 1 }).catch((e: unknown) => say('note', `${message(e)}\n`));
}

export async function pause(): Promise<void> {
  if (!session || useDebugStore.getState().status !== 'running') return;
  let { thread } = useDebugStore.getState();
  thread ??= (await session.dap.request<{ threads: { id: number }[] }>('threads').catch(() => null))?.threads[0]?.id ?? 1;
  await session?.dap.request('pause', { threadId: thread }).catch((e: unknown) => say('note', `${message(e)}\n`));
}

export async function stop(): Promise<void> {
  if (useDebugStore.getState().status === 'idle') return;
  const s = session;
  end();
  if (s) await Promise.race([s.dap.request('disconnect', { terminateDebuggee: s.again.request === 'launch' }).catch(() => undefined), new Promise((r) => setTimeout(r, 500))]);
  s?.dap.close('The program has ended.');
  // Not one that was started meanwhile.
  if (!session) await debugService.stop().catch(() => undefined);
}

function end(): void {
  turn++;
  session?.stop();
  session = null;
  highlight(null);
  setHoverValue(null);
  useDebugStore.setState((s) => ({ ...FRESH, threads: [], frames: [], scopes: [], stops: s.stops + 1 }));
}

/** The debugger itself ended, asked or not. */
export function handleDebugEnd(e: DebugEndPayload): void {
  if (!session || session.id !== e.id) return;
  const { dap } = session;
  if (e.stderr.trim()) say('err', `${e.stderr.trim().slice(-2000)}\n`);
  end();
  dap.close('The debugger ended.');
}

/** The project was closed. */
export function resetDebug(): void {
  if (useDebugStore.getState().status !== 'idle') void stop();
  useDebugStore.setState({ console: [], configs: [], picked: null, watch: [] });
}

// ---- values -----------------------------------------------------------------------------------------

export async function variables(ref: number): Promise<Variable[]> {
  if (!session) return [];
  return (await session.dap.request<{ variables: Variable[] }>('variables', { variablesReference: ref })).variables;
}

export async function evaluate(expression: string, context: 'watch' | 'hover' | 'repl'): Promise<Variable> {
  if (!session) throw new Error('Nothing is being debugged.');
  const { frame } = useDebugStore.getState();
  const r = await session.dap.request<{ result: string; type?: string; variablesReference: number }>('evaluate', { expression, context, ...(frame === null ? {} : { frameId: frame }) });
  return { name: expression, value: r.result, variablesReference: r.variablesReference, ...(r.type ? { type: r.type } : {}) };
}

export async function runInConsole(expression: string): Promise<void> {
  say('in', expression);
  try {
    say('result', (await evaluate(expression, 'repl')).value || '(nothing)');
  } catch (e) {
    say('err', `${message(e)}\n`);
  }
}

async function hoverValue(expression: string): Promise<string | null> {
  if (useDebugStore.getState().status !== 'stopped') return null;
  return evaluate(expression, 'hover').then((v) => v.value, () => null);
}

