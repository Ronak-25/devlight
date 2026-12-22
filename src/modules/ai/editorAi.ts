import './editorAi.scss';
/**
 * Claude in the editor: ⌘K rewrites the selection from an instruction (shown as a change to accept
 * or reject), and ghost-text suggestions while typing (Tab accepts, Esc dismisses; off until
 * turned on in Claude settings).
 */
import { completionStatus } from '@codemirror/autocomplete';
import { Prec, StateEffect, StateField, Transaction, type EditorState, type Extension, type Text } from '@codemirror/state';
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { aiService, newRequestId } from '../../services/ai';
import { toIpcError } from '../../services/ipc';
import { useWorkspaceStore } from '../../stores/workspace';
import { relativeTo } from '../../utils/path';
import { activePath, useEditorStore } from '../editor/editorStore';
import { loadAiSettings, useAiStore } from './aiStore';

/** Context sent each side of the cursor or selection (the backend cuts it again). */
const CONTEXT_BEFORE = 12_000;
const CONTEXT_AFTER = 4_000;
/** Typing pause before a suggestion is asked for. */
const SUGGEST_DELAY_MS = 400;
/** After a failed suggestion, wait this long before asking again. */
const SUGGEST_BACKOFF_MS = 60_000;

function fileInfo(): { path: string; language: string } {
  const path = activePath() ?? '';
  const root = useWorkspaceStore.getState().current?.root;
  const meta = path ? useEditorStore.getState().meta[path] : undefined;
  return { path: root && path ? relativeTo(path, root) : path, language: meta?.languageId ?? 'plaintext' };
}

// ---- ⌘K inline edit ------------------------------------------------------------------------------

type Phase = 'prompt' | 'working' | 'review';

interface InlineEdit {
  from: number;
  to: number;
  phase: Phase;
  /** The running request. */
  id: string | null;
  /** The code that would replace from..to. */
  result: string;
  error: string | null;
}

const startEdit = StateEffect.define<{ from: number; to: number }>();
const patchEdit = StateEffect.define<Partial<InlineEdit>>();
const endEdit = StateEffect.define<null>();

const inlineEdit = StateField.define<InlineEdit | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(startEdit)) value = { ...e.value, phase: 'prompt', id: null, result: '', error: null };
      else if (e.is(endEdit)) value = null;
      else if (e.is(patchEdit) && value) value = { ...value, ...e.value };
    }
    if (!value || !tr.docChanged) return value;
    // Someone else changed the code being rewritten: the proposal no longer fits.
    if (value.phase !== 'prompt' && tr.changes.touchesRange(value.from, value.to)) {
      if (value.id) void aiService.cancel(value.id).catch(() => undefined);
      return null;
    }
    const from = tr.changes.mapPos(value.from, 1);
    return { ...value, from, to: Math.max(from, tr.changes.mapPos(value.to, -1)) };
  },
});

const inlineEditDecorations = EditorView.decorations.compute([inlineEdit], (state) => {
  const v = state.field(inlineEdit);
  return v ? editDecorations(state, v) : Decoration.none;
});

function lineStart(state: EditorState, pos: number): number {
  return state.doc.lineAt(pos).from;
}

function editDecorations(state: EditorState, v: InlineEdit): DecorationSet {
  const ranges = [Decoration.widget({ widget: new PromptWidget(v.phase, v.error), block: true, side: -1 }).range(lineStart(state, v.from))];
  if (v.phase === 'review') {
    if (v.to > v.from) {
      for (let pos = lineStart(state, v.from); pos <= v.to; ) {
        const line = state.doc.lineAt(pos);
        ranges.push(Decoration.line({ class: 'cm-ai-del-line' }).range(line.from));
        if (line.to >= v.to || line.number === state.doc.lines) break;
        pos = line.to + 1;
      }
    }
    ranges.push(Decoration.widget({ widget: new ResultWidget(v.result), block: true, side: 1 }).range(state.doc.lineAt(v.to).to));
  }
  return Decoration.set(ranges, true);
}

class PromptWidget extends WidgetType {
  constructor(
    readonly phase: Phase,
    readonly error: string | null,
  ) {
    super();
  }
  override eq(other: PromptWidget): boolean {
    return other.phase === this.phase && other.error === this.error;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('div');
    box.className = `cm-ai-prompt is-${this.phase}`;
    const input = document.createElement('input');
    input.className = 'cm-ai-prompt__input';
    input.placeholder = this.phase === 'review' ? 'Accept (⌘⏎) or reject (Esc) the change below' : 'Edit with Claude: describe the change…';
    input.setAttribute('aria-label', 'Instruction for Claude');
    input.disabled = this.phase !== 'prompt';
    input.value = lastInstruction;
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        lastInstruction = input.value;
        void runEdit(view, input.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelEdit(view);
      }
    });
    box.append(input);
    const status = document.createElement('span');
    status.className = 'cm-ai-prompt__status';
    status.textContent = this.error ?? (this.phase === 'working' ? 'Claude is writing…' : this.phase === 'prompt' ? 'Enter to send · Esc to close' : '');
    if (this.error) status.classList.add('is-error');
    box.append(status);
    if (this.phase === 'review') {
      box.append(button('Accept', 'is-primary', () => acceptEdit(view)), button('Reject', '', () => cancelEdit(view)));
    } else if (this.phase === 'working') {
      box.append(button('Stop', '', () => cancelEdit(view)));
    }
    if (this.phase === 'prompt') requestAnimationFrame(() => input.focus());
    return box;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

class ResultWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  override eq(other: ResultWidget): boolean {
    return other.text === this.text;
  }
  toDOM(): HTMLElement {
    const pre = document.createElement('pre');
    pre.className = 'cm-ai-insert';
    pre.textContent = this.text || ' ';
    return pre;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

function button(label: string, cls: string, run: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `cm-ai-prompt__btn ${cls}`;
  b.textContent = label;
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', run);
  return b;
}

/** The instruction sent, kept in the box while Claude works and while the change is reviewed. */
let lastInstruction = '';

function openEdit(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const cur = view.state.field(inlineEdit, false);
  if (cur && cur.phase !== 'prompt') return true;
  const sel = view.state.selection.main;
  void loadAiSettings();
  lastInstruction = '';
  view.dispatch({ effects: startEdit.of({ from: sel.from, to: sel.to }) });
  return true;
}

async function runEdit(view: EditorView, instruction: string): Promise<void> {
  const v = view.state.field(inlineEdit, false);
  if (!v || v.phase !== 'prompt' || !instruction.trim()) return;
  await loadAiSettings();
  const id = newRequestId('edit');
  const doc = view.state.doc;
  const { path, language } = fileInfo();
  view.dispatch({ effects: patchEdit.of({ phase: 'working', id, error: null }) });
  try {
    const result = await aiService.edit(
      {
        id,
        model: useAiStore.getState().settings.model,
        path,
        language,
        instruction,
        before: doc.sliceString(Math.max(0, v.from - CONTEXT_BEFORE), v.from),
        selection: doc.sliceString(v.from, v.to),
        after: doc.sliceString(v.to, Math.min(doc.length, v.to + CONTEXT_AFTER)),
      },
      () => undefined,
    );
    const now = view.state.field(inlineEdit, false);
    if (!now || now.id !== id) return; // closed meanwhile
    if (result === null) view.dispatch({ effects: endEdit.of(null) });
    else {
      view.dispatch({ effects: patchEdit.of({ phase: 'review', id: null, result }) });
      view.focus(); // so ⌘⏎ and Esc reach the editor
    }
  } catch (e) {
    const now = view.state.field(inlineEdit, false);
    if (now?.id === id) view.dispatch({ effects: patchEdit.of({ phase: 'prompt', id: null, error: toIpcError(e).message }) });
  }
}

function acceptEdit(view: EditorView): boolean {
  const v = view.state.field(inlineEdit, false);
  if (!v || v.phase !== 'review') return false;
  view.dispatch({
    changes: { from: v.from, to: v.to, insert: v.result },
    effects: endEdit.of(null),
    selection: { anchor: v.from, head: v.from + v.result.length },
    userEvent: 'input.ai',
    scrollIntoView: true,
  });
  view.focus();
  return true;
}

function cancelEdit(view: EditorView): boolean {
  const v = view.state.field(inlineEdit, false);
  if (!v) return false;
  if (v.id) void aiService.cancel(v.id).catch(() => undefined);
  view.dispatch({ effects: endEdit.of(null) });
  view.focus();
  return true;
}

// ---- ghost-text suggestions ---------------------------------------------------------------------

interface Ghost {
  pos: number;
  text: string;
}

const setGhost = StateEffect.define<Ghost | null>();

const ghost = StateField.define<Ghost | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    if (!value) return null;
    if (tr.docChanged) {
      // Typing the suggestion's next characters keeps the rest of it.
      let typed: string | null = null;
      let at = -1;
      let count = 0;
      tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
        count++;
        if (fromA === toA && fromA === value.pos) {
          typed = inserted.toString();
          at = fromA;
        }
      });
      const t = typed as string | null;
      if (count === 1 && at === value.pos && t && value.text.startsWith(t) && t.length < value.text.length) {
        return { pos: value.pos + t.length, text: value.text.slice(t.length) };
      }
      return null;
    }
    if (tr.selection && tr.state.selection.main.head !== value.pos) return null;
    return value;
  },
  provide: (f) =>
    EditorView.decorations.from(f, (g) =>
      g ? Decoration.set([Decoration.widget({ widget: new GhostWidget(g.text), side: 1 }).range(g.pos)]) : Decoration.none,
    ),
});

class GhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  override eq(other: GhostWidget): boolean {
    return other.text === this.text;
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-ai-ghost';
    span.textContent = this.text;
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
}

function acceptGhost(view: EditorView): boolean {
  const g = view.state.field(ghost, false);
  if (!g || view.state.selection.main.head !== g.pos || !view.state.selection.main.empty) return false;
  view.dispatch({
    changes: { from: g.pos, insert: g.text },
    selection: { anchor: g.pos + g.text.length },
    effects: setGhost.of(null),
    userEvent: 'input.complete',
    scrollIntoView: true,
  });
  return true;
}

function dismissGhost(view: EditorView): boolean {
  if (!view.state.field(ghost, false)) return false;
  view.dispatch({ effects: setGhost.of(null) });
  return true;
}

/** Only where a suggestion makes sense: an empty cursor at the end of a line, or before closers. */
export function suggestHere(state: EditorState): boolean {
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1 || state.readOnly) return false;
  const line = state.doc.lineAt(sel.head);
  const rest = state.sliceDoc(sel.head, line.to);
  return /^[\s)\]}>"'`;,]*$/.test(rest);
}

let backoffUntil = 0;

const suggester = ViewPlugin.fromClass(
  class {
    timer: ReturnType<typeof setTimeout> | undefined;
    request: string | null = null;

    constructor(readonly view: EditorView) {
      void loadAiSettings();
    }

    update(u: ViewUpdate): void {
      // Typing and Enter ask for a suggestion; pasting, deleting and accepted changes do not.
      const typed = u.transactions.some((tr) => tr.isUserEvent('input.type') || tr.annotation(Transaction.userEvent) === 'input');
      if (u.docChanged || u.selectionSet || u.focusChanged) this.cancel();
      if (typed && u.view.hasFocus) this.timer = setTimeout(() => void this.suggest(), SUGGEST_DELAY_MS);
    }

    cancel(): void {
      clearTimeout(this.timer);
      if (this.request) void aiService.cancel(this.request).catch(() => undefined);
      this.request = null;
    }

    async suggest(): Promise<void> {
      const { view } = this;
      const { settings, status } = useAiStore.getState();
      if (!settings.autocomplete || status?.credential === 'none' || Date.now() < backoffUntil) return;
      const state = view.state;
      if (!view.hasFocus || !suggestHere(state) || completionStatus(state) !== null) return;
      if (state.field(inlineEdit, false) || state.field(ghost, false)) return;
      const pos = state.selection.main.head;
      const doc: Text = state.doc;
      const id = newRequestId('complete');
      this.request = id;
      const { path, language } = fileInfo();
      try {
        const text = await aiService.complete({
          id,
          model: settings.completionModel,
          path,
          language,
          before: doc.sliceString(Math.max(0, pos - CONTEXT_BEFORE), pos),
          after: doc.sliceString(pos, Math.min(doc.length, pos + CONTEXT_AFTER)),
        });
        if (this.request !== id) return;
        this.request = null;
        // Only if nothing moved while Claude was thinking.
        if (!text || view.state.doc !== doc || view.state.selection.main.head !== pos) return;
        view.dispatch({ effects: setGhost.of({ pos, text }) });
      } catch {
        if (this.request === id) this.request = null;
        backoffUntil = Date.now() + SUGGEST_BACKOFF_MS;
      }
    }

    destroy(): void {
      this.cancel();
    }
  },
);

/** Claude's editor features, for every document. */
export function claudeEditor(): Extension {
  return [
    inlineEdit,
    inlineEditDecorations,
    ghost,
    suggester,
    Prec.highest(
      keymap.of([
        { key: 'Tab', run: acceptGhost },
        { key: 'Escape', run: (v) => dismissGhost(v) || cancelEdit(v) },
        { key: 'Mod-k', run: openEdit, preventDefault: true },
        { key: 'Mod-Enter', run: acceptEdit },
      ]),
    ),
  ];
}

/** For unit tests only. */
export const testing = { inlineEdit, startEdit, patchEdit, ghost, setGhost };
