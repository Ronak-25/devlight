/** The debugger's and the test runner's shortcuts, without their code until one is used. */
import { useDebugStore } from './debugStore';

const actions = (): Promise<typeof import('./debugActions')> => import('./debugActions');

export const startDebugging = (): void => void actions().then((m) => m.startOrContinue());
export const stopDebugging = (): void => {
  if (useDebugStore.getState().status !== 'idle') void actions().then((m) => m.stop());
};
export const stepDebugger = (how: 'next' | 'stepIn' | 'stepOut'): void => {
  if (useDebugStore.getState().status === 'stopped') void actions().then((m) => m.step(how));
};

export async function toggleBreakpointHere(): Promise<void> {
  const [{ cursorPlace }, { canDebug, toggleBreakpoint }, { docLanguage }] = await Promise.all([import('../editor/editorActions'), import('./breakpoints'), import('../editor/docLanguage')]);
  const at = cursorPlace();
  if (at && canDebug(at.state.facet(docLanguage))) toggleBreakpoint(at.path, at.line);
}

/** The test the cursor is in, or the whole file. */
export async function runTestHere(whole = false): Promise<void> {
  const [{ cursorPlace }, { testAtCursor }, { runTests }] = await Promise.all([import('../editor/editorActions'), import('../editor/runMarks'), import('../testing/testStore')]);
  const at = cursorPlace();
  if (at) await runTests(at.path, whole ? null : testAtCursor(at.state));
}
