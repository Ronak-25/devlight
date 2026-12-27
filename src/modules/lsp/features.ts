/** CodeMirror extensions backed by a language server: completion, hover, go-to, references, format. */
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { lintGutter } from '@codemirror/lint';
import { EditorState, Prec, type Extension } from '@codemirror/state';
import { hoverTooltip, keymap, type EditorView, type Tooltip } from '@codemirror/view';
import { highlightCodeBlocks } from '../markdown/codeHighlight';
import type { LspClient } from './client';
import { signatureHints } from './signature';
import {
  markupToText,
  offsetToPosition,
  pathToUri,
  positionToOffset,
  textEditsToChanges,
  type CompletionItem,
  type CompletionList,
  type Hover,
  type TextEdit,
} from './protocol';

const MAX_COMPLETIONS = 2000;
const MAX_DOC_CHARS = 12_000;
const WORD = /[\p{L}\p{N}_$]+/u;
const WORD_ONLY = /^[\p{L}\p{N}_$]*$/u;

/** LSP CompletionItemKind → CodeMirror completion type (icon). */
const KIND: Readonly<Record<number, string>> = {
  1: 'text', 2: 'method', 3: 'function', 4: 'class', 5: 'property', 6: 'variable', 7: 'class',
  8: 'interface', 9: 'namespace', 10: 'property', 11: 'constant', 12: 'constant', 13: 'enum',
  14: 'keyword', 15: 'text', 16: 'constant', 17: 'text', 18: 'variable', 19: 'namespace',
  20: 'enum', 21: 'constant', 22: 'class', 23: 'variable', 24: 'keyword', 25: 'type',
};

export interface FeatureCallbacks {
  goToDefinition(view: EditorView): void;
  findReferences(view: EditorView): void;
  format(view: EditorView): void;
  rename(view: EditorView): void;
  quickFix(view: EditorView): void;
}

/** Text of LSP docs as DOM: fenced blocks become highlighted <pre>, the rest plain paragraphs. */
export function renderDocs(text: string): HTMLElement {
  const root = document.createElement('div');
  root.className = 'lsp-docs';
  const clipped = text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS)}…` : text;
  const parts = clipped.split(/^```/m);
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      const nl = part.indexOf('\n');
      const lang = (nl < 0 ? '' : part.slice(0, nl)).trim();
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      if (lang) code.className = `language-${lang}`;
      code.textContent = (nl < 0 ? part : part.slice(nl + 1)).replace(/\n$/, '');
      pre.append(code);
      root.append(pre);
    } else {
      for (const para of part.split(/\n{2,}/)) {
        const t = para.trim();
        if (!t) continue;
        const p = document.createElement('p');
        // Markdown emphasis/escapes are shown literally minus the most common noise.
        p.textContent = t.replace(/\\([\\`*_{}[\]()#+\-.!<>])/g, '$1');
        root.append(p);
      }
    }
  });
  void highlightCodeBlocks(root, () => true);
  return root;
}

function completionSource(client: LspClient, path: string) {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const provider = client.capabilities.completionProvider;
    if (!provider || client.isClosed) return null;
    const word = ctx.matchBefore(WORD);
    const before = ctx.state.sliceDoc(Math.max(0, ctx.pos - 1), ctx.pos);
    const trigger = (provider.triggerCharacters ?? []).includes(before) ? before : null;
    if (!ctx.explicit && !word && !trigger) return null;
    const abort = new AbortController();
    ctx.addEventListener('abort', () => abort.abort(), { onDocChange: true });
    let result: CompletionItem[] | CompletionList | null;
    try {
      result = await client.request<CompletionItem[] | CompletionList | null>(
        'textDocument/completion',
        {
          textDocument: { uri: pathToUri(path) },
          position: offsetToPosition(ctx.state.doc, ctx.pos),
          context: trigger && !word ? { triggerKind: 2, triggerCharacter: trigger } : { triggerKind: 1 },
        },
        { signal: abort.signal, timeoutMs: 5000 },
      );
    } catch {
      return null;
    }
    if (!result || ctx.aborted) return null;
    const items = Array.isArray(result) ? result : result.items;
    const incomplete = !Array.isArray(result) && result.isIncomplete;
    const sorted = [...items].sort((a, b) => (a.sortText ?? a.label).localeCompare(b.sortText ?? b.label)).slice(0, MAX_COMPLETIONS);
    const from = word ? word.from : ctx.pos;
    const options: Completion[] = sorted.map((item, i) => toCompletion(item, i, sorted.length));
    return incomplete ? { from, options } : { from, options, validFor: WORD_ONLY };
  };
}

function toCompletion(item: CompletionItem, rank: number, total: number): Completion {
  const docs = markupToText(item.documentation);
  const edit = item.textEdit && 'range' in item.textEdit ? (item.textEdit as TextEdit) : null;
  const text = edit?.newText ?? item.insertText ?? item.label;
  const needsApply = edit !== null || text !== item.label || (item.additionalTextEdits?.length ?? 0) > 0;
  const completion: Completion = {
    label: item.label,
    // Keep the server's order among equally good matches.
    boost: total > 1 ? Math.round(40 - (80 * rank) / (total - 1)) : 0,
  };
  const type = item.kind ? KIND[item.kind] : undefined;
  if (type) completion.type = type;
  if (item.detail) completion.detail = item.detail.length > 80 ? `${item.detail.slice(0, 80)}…` : item.detail;
  if (docs) completion.info = () => renderDocs(docs);
  if (needsApply) {
    completion.apply = (view, _c, from, to) => {
      const doc = view.state.doc;
      const start = edit ? Math.min(positionToOffset(doc, edit.range.start), from) : from;
      const extra = textEditsToChanges(doc, item.additionalTextEdits ?? []).filter((c) => c.to <= start || c.from >= to);
      view.dispatch({
        changes: [...extra, { from: start, to, insert: text }],
        selection: { anchor: start + text.length + extra.filter((c) => c.to <= start).reduce((n, c) => n + c.insert.length - (c.to - c.from), 0) },
        userEvent: 'input.complete',
        scrollIntoView: true,
      });
    };
  }
  return completion;
}

function hoverSource(client: LspClient, path: string) {
  return async (view: EditorView, pos: number): Promise<Tooltip | null> => {
    if (!client.capabilities.hoverProvider || client.isClosed) return null;
    let hover: Hover | null;
    try {
      hover = await client.request<Hover | null>(
        'textDocument/hover',
        { textDocument: { uri: pathToUri(path) }, position: offsetToPosition(view.state.doc, pos) },
        { timeoutMs: 5000 },
      );
    } catch {
      return null;
    }
    const text = hover ? markupToText(hover.contents).trim() : '';
    if (!hover || !text) return null;
    const start = hover.range ? positionToOffset(view.state.doc, hover.range.start) : pos;
    const end = hover.range ? positionToOffset(view.state.doc, hover.range.end) : pos;
    return {
      pos: start,
      end,
      above: true,
      create: () => {
        const dom = renderDocs(text);
        dom.classList.add('lsp-hover');
        return { dom };
      },
    };
  };
}

export function lspFeatures(client: LspClient, path: string, cb: FeatureCallbacks): Extension {
  const run = (fn: (v: EditorView) => void) => (view: EditorView) => {
    fn(view);
    return true;
  };
  return [
    EditorState.languageData.of(() => [{ autocomplete: completionSource(client, path) }]),
    hoverTooltip(hoverSource(client, path), { hoverTime: 400 }),
    signatureHints(client, path),
    lintGutter(),
    Prec.high(
      keymap.of([
        { key: 'F12', run: run(cb.goToDefinition) },
        { key: 'Shift-F12', run: run(cb.findReferences) },
        { key: 'Shift-Alt-f', run: run(cb.format) },
        { key: 'F2', run: run(cb.rename) },
        { key: 'Mod-.', run: run(cb.quickFix) },
      ]),
    ),
  ];
}
