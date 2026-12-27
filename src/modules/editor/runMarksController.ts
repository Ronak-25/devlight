/** What a click on a ▶ or a line number does. The test runner and the debugger load on first use. */
import { openContextMenu, type MenuItem } from '../../components/ContextMenu';
import { askText } from '../../stores/dialog';
import { breakpointAt, editBreakpoint, loadBreakpoints, moveBreakpoints, toggleBreakpoint, useBreakpoints } from '../debug/breakpoints';
import { loadBookmarks, moveBookmarks, useBookmarks } from '../todos/bookmarks';
import { runTests, showTests } from '../testing/testStore';
import { useWorkspaceStore } from '../../stores/workspace';
import { docs, onDocEvent } from './registry';
import { setRunMarkActions } from './runMarks';

async function ask(path: string, line: number, what: 'condition' | 'log'): Promise<void> {
  const had = breakpointAt(path, line);
  const text = await askText(
    what === 'condition'
      ? { title: `Stop at line ${line} only when`, message: 'An expression in the file’s language, for example count > 10', initial: had?.condition ?? '' }
      : { title: `Print when line ${line} runs`, message: 'The program does not stop. Put names in braces: total is {total}', initial: had?.log ?? '' },
  );
  if (text === null) return;
  const { [what]: _old, ...rest } = had ?? { line };
  editBreakpoint(path, text.trim() ? { ...rest, line, [what]: text.trim() } : { ...rest, line });
}

export function startRunMarks(): () => void {
  setRunMarkActions({
    runTest: (path, mark) => void runTests(path, mark),
    testMenu: (path, mark, e) => {
      void import('../debug/debugActions').then((d) => {
        const items: MenuItem[] = [{ label: mark.group ? 'Run These Tests' : 'Run Test', run: () => void runTests(path, mark) }];
        if (d.canDebugTest(path)) items.push({ label: 'Debug Test', run: () => void d.debugTest(path, mark) });
        items.push({ label: 'Run All in This File', run: () => void runTests(path, null) }, 'separator', { label: 'Show Results', run: showTests });
        openContextMenu(e.clientX, e.clientY, items);
      });
    },
    toggle: toggleBreakpoint,
    breakpointMenu: (path, line, e) => {
      const had = breakpointAt(path, line);
      openContextMenu(e.clientX, e.clientY, [
        { label: had ? 'Remove Breakpoint' : 'Add Breakpoint', hint: 'F9', run: () => toggleBreakpoint(path, line) },
        { label: had?.condition ? 'Edit Condition…' : 'Stop Only When…', run: () => void ask(path, line, 'condition') },
        { label: had?.log ? 'Edit Message…' : 'Print Instead of Stopping…', run: () => void ask(path, line, 'log') },
      ]);
    },
  });
  void loadBreakpoints();
  void loadBookmarks();
  const unload = useWorkspaceStore.subscribe((s, prev) => {
    if (s.current?.root !== prev.current?.root) {
      void loadBreakpoints();
      void loadBookmarks();
    }
  });
  const undoc = onDocEvent((e) => {
    const rec = e.type === 'edited' ? docs.get(e.path) : undefined;
    if (e.type !== 'edited' || !rec || !(useBreakpoints.getState().files[e.path] || useBookmarks.getState().files[e.path])) return;
    const after = e.changes.apply(e.before);
    moveBreakpoints(e.path, e.changes, e.before, after);
    moveBookmarks(e.path, e.changes, e.before, after);
  });
  return () => {
    unload();
    undoc();
  };
}
