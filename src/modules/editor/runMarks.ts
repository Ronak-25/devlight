/**
 * In files with tests, a ▶ beside each; in files that can be debugged, breakpoints on the line
 * numbers and the line the program stopped at. Tests are looked for once after a pause in typing.
 */
import './runMarks.scss';
import { RangeSet, StateEffect, StateField, type EditorState, type Extension, type Text } from '@codemirror/state';
import { Decoration, EditorView, gutter, GutterMarker, gutterLineClass, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { canDebug, useBreakpoints, type Breakpoint } from '../debug/breakpoints';
import { debugHover } from '../debug/hover';
import { findTests, mayHaveTests, type TestMark } from '../testing/findTests';
import type { TestStatus } from '../testing/reports';
import { statusOf, useTestStore } from '../testing/testStore';
import { docLanguage } from './docLanguage';
import { shown, views } from './registry';

const PAUSE_MS = 300;

export interface RunMarkActions {
  runTest: (path: string, mark: TestMark) => void;
  testMenu: (path: string, mark: TestMark, e: MouseEvent) => void;
  toggle: (path: string, line: number) => void;
  breakpointMenu: (path: string, line: number, e: MouseEvent) => void;
}
let actions: RunMarkActions | null = null;
export const setRunMarkActions = (a: RunMarkActions): void => void (actions = a);

export const pathOf = (view: EditorView): string | null => {
  for (const [pane, v] of views) if (v === view) return shown.get(pane) ?? null;
  return null;
};

// ---- tests ----------------------------------------------------------------------------------------

type Look = TestStatus | 'running' | 'none';

class TestMarker extends GutterMarker {
  constructor(
    readonly test: TestMark,
    readonly look: Look,
  ) {
    super();
  }
  override eq(o: TestMarker): boolean {
    return o.look === this.look && o.test.name === this.test.name && o.test.group === this.test.group;
  }
  override toDOM(): Node {
    const el = document.createElement('div');
    el.className = `cm-testMark is-${this.look}`;
    const what = this.look === 'passed' ? 'Passed. ' : this.look === 'failed' ? 'Failed. ' : '';
    el.title = this.look === 'running' ? 'Running…' : `${what}Click to run ${this.test.group ? 'these tests' : 'this test'}`;
    return el;
  }
}

const setTests = StateEffect.define<{ tests: readonly TestMark[]; looks: readonly Look[] }>();

const testsField = StateField.define<{ tests: readonly TestMark[]; marks: RangeSet<TestMarker> }>({
  create: () => ({ tests: [], marks: RangeSet.empty }),
  update(v, tr) {
    if (tr.docChanged && v.marks.size > 0) v = { ...v, marks: v.marks.map(tr.changes) };
    for (const e of tr.effects) {
      if (!e.is(setTests)) continue;
      const { tests, looks } = e.value;
      const { doc } = tr.state;
      v = {
        tests,
        marks: RangeSet.of(
          tests.flatMap((t, i) => (t.line <= doc.lines ? [new TestMarker(t, looks[i] ?? 'none').range(doc.line(t.line).from)] : [])),
          true,
        ),
      };
    }
    return v;
  },
});

function looksOf(path: string, tests: readonly TestMark[]): Look[] {
  const { running, byFile } = useTestStore.getState();
  const results = byFile[path];
  return tests.map((t) => {
    const r = running?.path === path ? running : null;
    if (r && (!r.mark || r.mark.name === t.name || (r.mark.group && (t.name.startsWith(`${r.mark.name} `) || t.name.startsWith(`${r.mark.name}::`))))) return 'running';
    return statusOf(results, t) ?? 'none';
  });
}

const markAt = (view: EditorView, pos: number): TestMark | null => {
  let found: TestMark | null = null;
  view.state.field(testsField).marks.between(pos, pos, (_f, _t, m) => {
    found = m.test;
    return false;
  });
  return found;
};

const testGutter = gutter({
  class: 'cm-testGutter',
  markers: (view) => view.state.field(testsField).marks,
  domEventHandlers: {
    mousedown(view, line, event) {
      const e = event as MouseEvent;
      const mark = markAt(view, line.from);
      const path = pathOf(view);
      if (!mark || !path) return false;
      if (e.button === 0 && !e.ctrlKey) actions?.runTest(path, mark);
      return true;
    },
    contextmenu(view, line, event) {
      const mark = markAt(view, line.from);
      const path = pathOf(view);
      if (!mark || !path) return false;
      event.preventDefault();
      actions?.testMenu(path, mark, event as MouseEvent);
      return true;
    },
  },
});

/** Looks for tests again, or only colours them again. */
class Finder {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly stop: () => void;

  constructor(private readonly view: EditorView) {
    this.later(0);
    this.stop = useTestStore.subscribe((s, prev) => {
      if ((s.running !== prev.running || s.byFile !== prev.byFile) && this.view.state.field(testsField).tests.length > 0) this.later(0);
    });
  }
  update(u: ViewUpdate): void {
    if (u.docChanged || u.startState.facet(docLanguage) !== u.state.facet(docLanguage)) this.later(PAUSE_MS);
  }
  private later(ms: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.find(), ms);
  }
  private find(): void {
    const { state } = this.view;
    const path = pathOf(this.view);
    const language = state.facet(docLanguage);
    const had = state.field(testsField);
    const tests = path && mayHaveTests(path, language) ? findTests(state.doc.iterLines(), language) : [];
    if (tests.length === 0 && had.tests.length === 0) return;
    this.view.dispatch({ effects: setTests.of({ tests, looks: path ? looksOf(path, tests) : [] }) });
  }
  destroy(): void {
    clearTimeout(this.timer);
    this.stop();
  }
}

/** The test the cursor is in: the last that starts above it. */
export function testAtCursor(state: EditorState): TestMark | null {
  const line = state.doc.lineAt(state.selection.main.head).number;
  let found: TestMark | null = null;
  for (const t of state.field(testsField, false)?.tests ?? []) if (t.line <= line) found = t;
  return found;
}

// ---- breakpoints ----------------------------------------------------------------------------------

class LineMark extends GutterMarker {
  constructor(cls: string) {
    super();
    this.elementClass = cls;
  }
}
const PLAIN = new LineMark('cm-breakpoint');
const LIMITED = new LineMark('cm-breakpoint is-limited');
const LOG = new LineMark('cm-breakpoint is-log');
const markOf = (b: Breakpoint): LineMark => (b.log ? LOG : b.condition ? LIMITED : PLAIN);

export const setBreakpoints = StateEffect.define<readonly Breakpoint[]>();
/** The line the program stopped at; null when it runs. */
export const setStopped = StateEffect.define<number | null>();

const breakField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(v, tr) {
    if (tr.docChanged && v.size > 0) v = v.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setBreakpoints)) {
        const { doc } = tr.state;
        v = RangeSet.of(e.value.filter((b) => b.line <= doc.lines).map((b) => markOf(b).range(doc.line(b.line).from)), true);
      }
    }
    return v;
  },
  provide: (f) => gutterLineClass.from(f),
});

const STOPPED = Decoration.line({ class: 'cm-stoppedLine' });
const stoppedField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(v, tr) {
    if (tr.docChanged) v = v.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setStopped)) v = e.value !== null && e.value <= tr.state.doc.lines ? Decoration.set(STOPPED.range(tr.state.doc.line(e.value).from)) : Decoration.none;
    }
    return v;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const same = (a: readonly Breakpoint[], b: RangeSet<GutterMarker>, doc: Text): boolean => {
  if (a.length !== b.size) return false;
  const it = b.iter();
  for (const x of a) {
    if (!it.value || it.value !== markOf(x) || x.line > doc.lines || doc.line(x.line).from !== it.from) return false;
    it.next();
  }
  return true;
};

const breakSync = ViewPlugin.define((view) => {
  const sync = (): void => {
    const path = pathOf(view);
    const list = (path && useBreakpoints.getState().files[path]) || [];
    // Moved with the text already: nothing to draw again.
    if (!same(list, view.state.field(breakField), view.state.doc)) view.dispatch({ effects: setBreakpoints.of(list) });
  };
  // Not while the view is being updated.
  let queued = false;
  let alive = true;
  const later = (): void => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (alive) sync();
    });
  };
  later();
  const stop = useBreakpoints.subscribe(later);
  return {
    destroy: () => {
      alive = false;
      stop();
    },
  };
});

/** For `lineNumbers`: a click on a number sets a breakpoint, a right-click opens its menu. */
export const lineNumberEvents = {
  mousedown(view: EditorView, line: { from: number }, event: Event): boolean {
    const e = event as MouseEvent;
    const path = pathOf(view);
    if (e.button !== 0 || e.ctrlKey || !path || !canDebug(view.state.facet(docLanguage))) return false;
    actions?.toggle(path, view.state.doc.lineAt(line.from).number);
    return true;
  },
  contextmenu(view: EditorView, line: { from: number }, event: Event): boolean {
    const path = pathOf(view);
    if (!path || !canDebug(view.state.facet(docLanguage))) return false;
    event.preventDefault();
    actions?.breakpointMenu(path, view.state.doc.lineAt(line.from).number, event as MouseEvent);
    return true;
  },
};

const debuggable = EditorView.editorAttributes.compute([docLanguage], (s): Record<string, string> => (canDebug(s.facet(docLanguage)) ? { class: 'cm-canDebug' } : {}));

/** Before the line numbers. */
export const runMarks = (): Extension => [testsField, testGutter, ViewPlugin.fromClass(Finder), breakField, stoppedField, breakSync, debuggable, debugHover()];
