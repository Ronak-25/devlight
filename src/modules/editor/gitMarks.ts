/**
 * What Git adds to an open file: marks beside changed lines (press one to see the old text, stage
 * or revert it), buttons on merge conflicts, and who last changed the line the cursor is on.
 * This part only draws; `gitMarksController` works out what, after a pause, for files in view.
 */
import type { Chunk } from '@codemirror/merge';
import { RangeSet, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, gutter, GutterMarker, WidgetType, type DecorationSet } from '@codemirror/view';
import type { GitFileAuthors, GitLineAuthor } from '../../types/ipc';
import { findConflicts, resolveConflict, type ConflictChoice, type MergeConflict } from './conflicts';

export interface Changes {
  chunks: readonly Chunk[];
  /** The staged text the file is compared with. */
  base: Text;
}

export interface LineNote {
  /** From 1. */
  line: number;
  text: string;
  title: string;
  onClick: () => void;
  onMenu: (x: number, y: number) => void;
}

/** What the buttons of an open mark do; set once by the controller. */
export interface MarkActions {
  stage: (view: EditorView, chunk: Chunk, changes: Changes) => void;
  /** A commit in the authors' column was picked; `at`: with the right button. */
  author: (view: EditorView, who: GitLineAuthor, at: { x: number; y: number } | null) => void;
}
let actions: MarkActions | null = null;
export const setMarkActions = (a: MarkActions): void => void (actions = a);

export const setChanges = StateEffect.define<Changes | null>();
export const setConflicts = StateEffect.define<readonly MergeConflict[]>();
export const setLineNote = StateEffect.define<LineNote | null>();
const setPeek = StateEffect.define<number | null>();

// ---- change marks ---------------------------------------------------------------------------------

class Mark extends GutterMarker {
  constructor(readonly kind: 'added' | 'changed' | 'removed') {
    super();
    this.elementClass = `cm-gitMark is-${kind}`;
  }
}
const ADDED = new Mark('added');
const CHANGED = new Mark('changed');
const REMOVED = new Mark('removed');

interface MarksState {
  changes: Changes | null;
  /** The text the chunks are for; edits move the marks until they are worked out again. */
  doc: Text;
  marks: RangeSet<GutterMarker>;
  peek: number | null;
}

function buildMarks(doc: Text, changes: Changes | null): RangeSet<GutterMarker> {
  if (!changes) return RangeSet.empty;
  const b = new RangeSetBuilder<GutterMarker>();
  let last = -1;
  for (const c of changes.chunks) {
    if (c.fromB === c.toB) {
      const { from } = doc.lineAt(Math.min(c.fromB, doc.length));
      if (from > last) b.add(from, from, REMOVED);
      last = Math.max(last, from);
      continue;
    }
    const mark = c.fromA === c.toA ? ADDED : CHANGED;
    for (let pos = c.fromB; pos < c.toB && pos <= doc.length; ) {
      const line = doc.lineAt(pos);
      if (line.from > last) b.add(line.from, line.from, mark);
      last = Math.max(last, line.from);
      pos = line.to + 1;
    }
  }
  return b.finish();
}

const marksField = StateField.define<MarksState>({
  create: (s) => ({ changes: null, doc: s.doc, marks: RangeSet.empty, peek: null }),
  update(v, tr) {
    if (tr.docChanged && v.changes) v = { ...v, marks: v.marks.map(tr.changes), peek: null };
    for (const e of tr.effects) {
      if (e.is(setChanges)) v = { changes: e.value, doc: tr.state.doc, marks: buildMarks(tr.state.doc, e.value), peek: null };
      else if (e.is(setPeek)) v = { ...v, peek: e.value };
    }
    return v;
  },
  provide: (f) =>
    EditorView.decorations.from(f, (v): DecorationSet => {
      const chunk = v.peek === null ? undefined : v.changes?.chunks[v.peek];
      if (!chunk || !v.changes || v.peek === null) return Decoration.none;
      const { from } = v.doc.lineAt(Math.min(chunk.fromB, v.doc.length));
      return Decoration.set(Decoration.widget({ widget: new PeekWidget(v.changes, v.peek), block: true, side: -1 }).range(from));
    }),
});

/** Which change a line belongs to, while the marks are up to date. */
function chunkAt(state: EditorState, pos: number): number {
  const v = state.field(marksField, false);
  if (!v?.changes || !v.doc.eq(state.doc)) return -1;
  const line = state.doc.lineAt(pos);
  return v.changes.chunks.findIndex((c) =>
    c.fromB === c.toB ? Math.min(c.fromB, state.doc.length) >= line.from && c.fromB <= line.to + (line.to === state.doc.length ? 1 : 0) : c.fromB <= line.from && c.toB > line.from,
  );
}

/** Whether the line is part of a change that is not staged. */
export const isChangedLine = (state: EditorState, pos: number): boolean => chunkAt(state, pos) >= 0;

function button(label: string, className: string, run: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = label;
  b.addEventListener('mousedown', (e) => e.preventDefault()); // the cursor stays where it is
  b.addEventListener('click', run);
  return b;
}

const MAX_PEEK_LINES = 400;

/** The old text of one change, with what can be done about it. */
class PeekWidget extends WidgetType {
  constructor(
    readonly changes: Changes,
    readonly index: number,
  ) {
    super();
  }
  override eq(o: PeekWidget): boolean {
    return o.changes === this.changes && o.index === this.index;
  }
  toDOM(view: EditorView): HTMLElement {
    const { chunks, base } = this.changes;
    const chunk = chunks[this.index]!;
    const box = document.createElement('div');
    box.className = 'cm-gitPeek';
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', `Change ${this.index + 1} of ${chunks.length}`);
    const bar = box.appendChild(document.createElement('div'));
    bar.className = 'cm-gitPeek__bar';
    const title = bar.appendChild(document.createElement('span'));
    title.textContent = `Change ${this.index + 1} of ${chunks.length}`;
    const go = (by: number): void => {
      const next = this.index + by;
      const c = chunks[next];
      if (c) view.dispatch({ effects: [setPeek.of(next), EditorView.scrollIntoView(Math.min(c.fromB, view.state.doc.length), { y: 'center' })] });
    };
    const small = (label: string, kind: string, run: () => void, off = false): void => {
      const b = button('', `icon-btn cm-gitPeek__${kind}`, run);
      b.title = label;
      b.setAttribute('aria-label', label);
      b.disabled = off;
      bar.append(b);
    };
    small('Previous change', 'prev', () => go(-1), this.index === 0);
    small('Next change', 'next', () => go(1), this.index === chunks.length - 1);
    bar.appendChild(document.createElement('span')).className = 'cm-gitPeek__space';
    if (!view.state.readOnly) {
      bar.append(
        button('Stage', 'btn btn--small', () => actions?.stage(view, chunk, this.changes)),
        button('Revert', 'btn btn--small', () => revert(view, chunk, base)),
      );
    }
    small('Close', 'close', () => view.dispatch({ effects: setPeek.of(null) }));
    const old = box.appendChild(document.createElement('div'));
    old.className = 'cm-gitPeek__old';
    if (chunk.fromA === chunk.toA) {
      old.classList.add('is-empty');
      old.textContent = 'These lines are new.';
    } else {
      const lines = base.sliceString(chunk.fromA, chunk.endA).split('\n');
      old.textContent = lines.slice(0, MAX_PEEK_LINES).join('\n');
      if (lines.length > MAX_PEEK_LINES) old.append(`\n… ${lines.length - MAX_PEEK_LINES} more lines`);
    }
    return box;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

/** Puts the old lines back, as an edit that can be undone. */
function revert(view: EditorView, c: Chunk, base: Text): void {
  const { doc } = view.state;
  let insert = base.sliceString(c.fromA, Math.max(c.fromA, c.toA - 1));
  if (c.fromA !== c.toA && c.toB <= doc.length) insert += '\n';
  view.dispatch({ changes: { from: Math.min(c.fromB, doc.length), to: Math.min(doc.length, c.toB), insert }, userEvent: 'revert' });
  view.focus();
}

const marksGutter = gutter({
  class: 'cm-gitGutter',
  markers: (view) => view.state.field(marksField).marks,
  domEventHandlers: {
    mousedown(view, line, event) {
      const i = chunkAt(view.state, line.from);
      if (i < 0 || (event as MouseEvent).button !== 0) return false;
      const open = view.state.field(marksField).peek;
      view.dispatch({ effects: setPeek.of(open === i ? null : i) });
      return true;
    },
  },
});

// ---- merge conflicts ------------------------------------------------------------------------------

class ConflictBar extends WidgetType {
  constructor(readonly c: MergeConflict) {
    super();
  }
  override eq(o: ConflictBar): boolean {
    return o.c.current === this.c.current && o.c.incoming === this.c.incoming;
  }
  toDOM(view: EditorView): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'cm-conflictBar';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Merge conflict');
    const settle = (choice: ConflictChoice) => (): void => {
      // Found again: the text may have changed since this was drawn.
      const { doc } = view.state;
      const at = doc.lineAt(view.posAtDOM(bar)).number;
      const c = findConflicts(doc).find((x) => x.start === at);
      if (!c || view.state.readOnly) return;
      view.dispatch({ changes: resolveConflict(doc, c, choice), userEvent: 'input.conflict' });
      view.focus();
    };
    const name = (s: string): string => (s ? ` (${s.length > 40 ? `${s.slice(0, 39)}…` : s})` : '');
    bar.append(
      button(`Keep current${name(this.c.current)}`, 'cm-conflictBar__btn is-current', settle('current')),
      button(`Keep incoming${name(this.c.incoming)}`, 'cm-conflictBar__btn is-incoming', settle('incoming')),
      button('Keep both', 'cm-conflictBar__btn', settle('both')),
    );
    return bar;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

function conflictDecorations(state: EditorState, list: readonly MergeConflict[]): DecorationSet {
  const { doc } = state;
  const out: Range<Decoration>[] = [];
  const lines = (from: number, to: number, cls: string): void => {
    for (let n = from; n <= to; n++) out.push(Decoration.line({ class: cls }).range(doc.line(n).from));
  };
  for (const c of list) {
    out.push(Decoration.widget({ widget: new ConflictBar(c), block: true, side: -1 }).range(doc.line(c.start).from));
    lines(c.start, c.start, 'cm-conflict is-current is-marker');
    lines(c.start + 1, (c.base ?? c.middle) - 1, 'cm-conflict is-current');
    if (c.base !== null) lines(c.base, c.middle - 1, 'cm-conflict is-base');
    lines(c.middle, c.middle, 'cm-conflict is-marker');
    lines(c.middle + 1, c.end - 1, 'cm-conflict is-incoming');
    lines(c.end, c.end, 'cm-conflict is-incoming is-marker');
  }
  return Decoration.set(out, true);
}

const conflictField = StateField.define<DecorationSet>({
  create: (s) => conflictDecorations(s, findConflicts(s.doc)),
  update(v, tr) {
    if (tr.docChanged && v.size > 0) {
      // Few files have any: worked out at once, so a settled conflict never flickers.
      v = conflictDecorations(tr.state, findConflicts(tr.state.doc));
    }
    for (const e of tr.effects) if (e.is(setConflicts)) v = conflictDecorations(tr.state, e.value);
    return v;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export const hasConflicts = (state: EditorState): boolean => (state.field(conflictField, false)?.size ?? 0) > 0;

// ---- the author of a line -------------------------------------------------------------------------

class NoteWidget extends WidgetType {
  constructor(readonly note: LineNote) {
    super();
  }
  override eq(o: NoteWidget): boolean {
    return o.note.text === this.note.text && o.note.title === this.note.title;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-lineAuthor';
    el.textContent = this.note.text;
    el.title = this.note.title;
    el.setAttribute('aria-hidden', 'true');
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.button === 0) this.note.onClick();
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.note.onMenu(e.clientX, e.clientY);
    });
    return el;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

const noteField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(v, tr) {
    if (v.size > 0) {
      const at = v.iter().from;
      if (tr.docChanged || tr.state.doc.lineAt(tr.state.selection.main.head).to !== at) v = Decoration.none;
    }
    for (const e of tr.effects) {
      if (!e.is(setLineNote)) continue;
      v =
        e.value && e.value.line <= tr.state.doc.lines
          ? Decoration.set(Decoration.widget({ widget: new NoteWidget(e.value), side: 1 }).range(tr.state.doc.line(e.value.line).to))
          : Decoration.none;
    }
    return v;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// ---- the authors of all lines ---------------------------------------------------------------------

/** The authors for exactly the text now shown; `label`: what stands in the column. */
export interface Blame {
  authors: GitFileAuthors;
  label: (who: GitLineAuthor) => { text: string; title: string };
}
export const setBlame = StateEffect.define<Blame | null>();

class AuthorMark extends GutterMarker {
  constructor(
    readonly who: GitLineAuthor,
    readonly text: string,
    readonly title: string,
    /** 0 the oldest commit of the file, 100 the newest. */
    readonly fresh: number,
    readonly start: boolean,
  ) {
    super();
    this.elementClass = start ? 'is-start' : '';
  }
  override eq(o: AuthorMark): boolean {
    return o.who.hash === this.who.hash && o.text === this.text && o.start === this.start && o.fresh === this.fresh;
  }
  override toDOM(): Node {
    const el = document.createElement('span');
    el.textContent = this.start ? this.text : '\u00a0';
    el.title = this.title;
    el.style.setProperty('--fresh', `${this.fresh}%`);
    return el;
  }
}

/** One mark for each committed line; the first of a run of lines from one commit has the text. */
export function blameMarks(doc: Text, { authors, label }: Blame): RangeSet<GutterMarker> {
  const b = new RangeSetBuilder<GutterMarker>();
  const times = authors.commits.map((c) => c.time);
  const oldest = Math.min(...times);
  const span = Math.max(1, Math.max(...times) - oldest);
  const made = authors.commits.map((who) => {
    const { text, title } = label(who);
    const fresh = Math.round(((who.time - oldest) / span) * 100);
    return { start: new AuthorMark(who, text, title, fresh, true), more: new AuthorMark(who, text, title, fresh, false) };
  });
  let last = -1;
  const count = Math.min(doc.lines, authors.lines.length);
  for (let n = 1; n <= count; n++) {
    const at = authors.lines[n - 1]!;
    const marks = made[at];
    if (marks) {
      const { from } = doc.line(n);
      b.add(from, from, at === last ? marks.more : marks.start);
    }
    last = at;
  }
  return b.finish();
}

const blameField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(v, tr) {
    if (tr.docChanged && v.size > 0) v = v.map(tr.changes);
    for (const e of tr.effects) if (e.is(setBlame)) v = e.value ? blameMarks(tr.state.doc, e.value) : RangeSet.empty;
    return v;
  },
});

function authorAt(view: EditorView, pos: number): GitLineAuthor | null {
  let found: GitLineAuthor | null = null;
  view.state.field(blameField).between(pos, pos, (_from, _to, mark) => {
    if (mark instanceof AuthorMark) found = mark.who;
  });
  return found;
}

const pickAuthor = (menu: boolean) => (view: EditorView, line: { from: number }, event: Event): boolean => {
  const who = authorAt(view, line.from);
  const e = event as MouseEvent;
  if (!who || (!menu && e.button !== 0)) return false;
  e.preventDefault();
  actions?.author(view, who, menu ? { x: e.clientX, y: e.clientY } : null);
  return true;
};

const blameGutter = gutter({
  class: 'cm-blame',
  markers: (view) => view.state.field(blameField),
  domEventHandlers: { mousedown: pickAuthor(false), contextmenu: pickAuthor(true) },
});

/** Left of everything else beside the text. */
export function blameColumn(): Extension {
  return [blameField, blameGutter];
}

export function gitMarks(): Extension {
  return [marksField, marksGutter, conflictField, noteField];
}
