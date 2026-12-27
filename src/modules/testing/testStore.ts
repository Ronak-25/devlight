import { create } from 'zustand';
import { testService } from '../../services/dev';
import { toIpcError } from '../../services/ipc';
import { useLayoutStore } from '../../stores/layout';
import { tell } from '../../stores/away';
import { notify } from '../../stores/notify';
import { setBottomView, useUiStore } from '../../stores/ui';
import { baseName } from '../../utils/path';
import type { TestMark } from './findTests';
import { belongs, readReport, type TestResult, type TestStatus } from './reports';

export interface TestRun {
  path: string;
  /** Null: the whole file. */
  mark: TestMark | null;
  command: string;
  results: TestResult[];
  /** What the runner printed; shown when there is nothing better. */
  output: string;
  error: string | null;
}

interface TestState {
  running: { path: string; mark: TestMark | null } | null;
  last: TestRun | null;
  /** The latest result of each test, by file: the colours beside them. */
  byFile: Readonly<Record<string, Readonly<Record<string, TestStatus>>>>;
}

export const useTestStore = create<TestState>()(() => ({ running: null, last: null, byFile: {} }));

export const resetTests = (): void => useTestStore.setState({ running: null, last: null, byFile: {} });

export function statusOf(results: Readonly<Record<string, TestStatus>> | undefined, mark: TestMark): TestStatus | null {
  if (!results) return null;
  let found: TestStatus | null = null;
  for (const [name, status] of Object.entries(results)) {
    if (!belongs(name, mark)) continue;
    if (status === 'failed') return 'failed';
    if (found !== 'passed') found = status;
  }
  return found;
}

/** Shorter runs are waited for. */
const LONG_MS = 3000;
let stopped = false;

/** Saves the file, then runs its tests (or one). One run at a time. */
export async function runTests(path: string, mark: TestMark | null): Promise<void> {
  if (useTestStore.getState().running) {
    notify('Tests are running. Stop them first, or wait.');
    return;
  }
  useTestStore.setState({ running: { path, mark } });
  const began = Date.now();
  stopped = false;
  const { saveDoc } = await import('../editor/editorActions');
  let run: TestRun;
  try {
    await saveDoc(path);
    const r = await testService.run(path, mark?.name ?? null, mark?.group ?? false);
    // Jest and Vitest list every test of the file, the ones not asked for as skipped.
    const all = readReport(r, path);
    const results = mark ? all.filter((t) => t.status !== 'skipped' || belongs(t.name, mark)) : all;
    const failed = results.length === 0 && r.code !== 0;
    run = { path, mark, command: r.command, results, output: r.output, error: failed ? 'The tests did not run.' : null };
  } catch (e) {
    run = { path, mark, command: '', results: [], output: '', error: toIpcError(e).message };
  }
  if (!useTestStore.getState().running) return; // the project was closed
  if (stopped) {
    useTestStore.setState({ running: null });
    return;
  }
  useTestStore.setState((s) => ({
    running: null,
    last: run,
    byFile: { ...s.byFile, [path]: { ...(mark ? s.byFile[path] : {}), ...Object.fromEntries(run.results.map((t) => [t.name, t.status])) } },
  }));
  const bad = run.results.filter((t) => t.status === 'failed').length;
  const good = run.results.filter((t) => t.status === 'passed').length;
  if (Date.now() - began > LONG_MS) tell(run.error ? 'The tests did not run' : bad > 0 ? `${bad} ${bad === 1 ? 'test' : 'tests'} failed` : `${good} ${good === 1 ? 'test' : 'tests'} passed`, baseName(path));
  if (bad > 0 || run.error) {
    showTests();
  } else if (!testsShown()) {
    notify(good === 0 ? `No tests ran in ${baseName(path)}` : good === 1 ? 'Test passed' : `${good} tests passed`);
  }
}

export async function stopTests(): Promise<void> {
  stopped = true;
  await testService.stop().catch(() => undefined);
}

const testsShown = (): boolean => useLayoutStore.getState().visible.bottom && useUiStore.getState().bottom === 'tests';

export function showTests(): void {
  setBottomView('tests');
  if (!useLayoutStore.getState().visible.bottom) useLayoutStore.getState().toggle('bottom');
}
