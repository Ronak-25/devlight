/** Function hints: what a call takes, shown above it while its arguments are typed. */
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, keymap, showTooltip, ViewPlugin, type Tooltip, type ViewUpdate } from '@codemirror/view';
import type { LspClient } from './client';
import { markupToText, offsetToPosition, pathToUri, type SignatureHelp } from './protocol';

const PAUSE_MS = 60;
const MAX_DOC = 300;

const setHint = StateEffect.define<{ pos: number; help: SignatureHelp } | null>();

/** The parts of a signature's label before, at and after the argument being typed. */
export function splitLabel(help: SignatureHelp): { before: string; now: string; after: string; doc: string } | null {
  const s = help.signatures[help.activeSignature ?? 0] ?? help.signatures[0];
  if (!s) return null;
  const doc = (d: Parameters<typeof markupToText>[0]): string => {
    const text = markupToText(d).trim().split(/\n\s*\n/)[0] ?? '';
    return text.length > MAX_DOC ? `${text.slice(0, MAX_DOC)}…` : text;
  };
  const p = s.parameters?.[s.activeParameter ?? help.activeParameter ?? 0];
  let from = -1;
  let to = -1;
  if (Array.isArray(p?.label)) [from, to] = p.label;
  else if (p?.label) {
    // Not `a` in `name(…`: the arguments come after the bracket.
    from = s.label.indexOf(p.label, Math.max(0, s.label.indexOf('(')));
    to = from + p.label.length;
  }
  const about = doc(p?.documentation) || doc(s.documentation);
  if (from < 0) return { before: s.label, now: '', after: '', doc: about };
  return { before: s.label.slice(0, from), now: s.label.slice(from, to), after: s.label.slice(to), doc: about };
}

function tooltip(at: { pos: number; help: SignatureHelp }): Tooltip | null {
  const parts = splitLabel(at.help);
  if (!parts) return null;
  return {
    pos: at.pos,
    above: true,
    create: () => {
      const dom = document.createElement('div');
      dom.className = 'cm-signature';
      const line = dom.appendChild(document.createElement('div'));
      line.className = 'cm-signature__label';
      const now = document.createElement('strong');
      now.textContent = parts.now;
      line.append(parts.before, now, parts.after);
      const n = at.help.signatures.length;
      if (n > 1) line.appendChild(document.createElement('span')).textContent = ` ${(at.help.activeSignature ?? 0) + 1} of ${n}`;
      if (parts.doc) {
        const d = dom.appendChild(document.createElement('div'));
        d.className = 'cm-signature__doc';
        d.textContent = parts.doc;
      }
      return { dom };
    },
  };
}

const hint = StateField.define<{ pos: number; help: SignatureHelp } | null>({
  create: () => null,
  update(v, tr) {
    if (v && tr.docChanged) v = { ...v, pos: tr.changes.mapPos(v.pos) };
    for (const e of tr.effects) if (e.is(setHint)) v = e.value;
    return v;
  },
  provide: (f) => showTooltip.from(f, (v) => (v ? tooltip(v) : null)),
});

export function signatureHints(client: LspClient, path: string): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      private timer: ReturnType<typeof setTimeout> | undefined;
      private abort: AbortController | null = null;
      constructor(private readonly view: EditorView) {}

      update(u: ViewUpdate): void {
        const open = u.state.field(hint) !== null;
        const typed = u.docChanged && u.transactions.some((tr) => tr.isUserEvent('input'));
        if (typed) {
          const { head } = u.state.selection.main;
          const last = u.state.sliceDoc(head - 1, head);
          // `()` is typed as a pair: the cursor is between them.
          const opens = (client.capabilities.signatureHelpProvider?.triggerCharacters ?? ['(', ',']).includes(last);
          if (opens || open) this.ask(open);
        } else if (open && (u.docChanged || u.selectionSet)) this.ask(true);
      }

      ask(again: boolean): void {
        if (!client.capabilities.signatureHelpProvider || client.isClosed) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.run(again), PAUSE_MS);
      }

      private async run(again: boolean): Promise<void> {
        this.abort?.abort();
        const abort = (this.abort = new AbortController());
        const { state } = this.view;
        const { head } = state.selection.main;
        const help = await client
          .request<SignatureHelp | null>(
            'textDocument/signatureHelp',
            { textDocument: { uri: pathToUri(path) }, position: offsetToPosition(state.doc, head), context: { triggerKind: 1, isRetrigger: again } },
            { signal: abort.signal, timeoutMs: 3000 },
          )
          .catch(() => null);
        if (abort.signal.aborted || this.abort !== abort) return;
        const now = this.view.state;
        if (now.doc !== state.doc || now.selection.main.head !== head) return;
        const had = now.field(hint, false);
        if (had === undefined) return;
        const next = help && help.signatures.length > 0 ? help : null;
        if (!next && !had) return;
        // It stays where the call's arguments began, not under the cursor.
        this.view.dispatch({ effects: setHint.of(next ? { pos: had?.pos ?? head, help: next } : null) });
      }

      destroy(): void {
        clearTimeout(this.timer);
        this.abort?.abort();
      }
    },
  );
  return [
    hint,
    plugin,
    keymap.of([
      {
        key: 'Mod-Shift-Space',
        run: (view) => {
          view.plugin(plugin)?.ask(false);
          return true;
        },
      },
      {
        key: 'Escape',
        run: (view) => {
          if (!view.state.field(hint)) return false;
          view.dispatch({ effects: setHint.of(null) });
          return true;
        },
      },
    ]),
    EditorView.domEventHandlers({
      blur: (_e, view) => {
        if (view.state.field(hint, false)) view.dispatch({ effects: setHint.of(null) });
      },
    }),
  ];
}
