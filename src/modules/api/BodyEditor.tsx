import { useEffect, useRef } from 'react';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { findWidget } from '../editor/findWidget';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as placeholderExt,
} from '@codemirror/view';
import { devliteTheme } from '../editor/theme';
import { devliteHighlighting } from '../languages/highlight';
import { loadLanguage } from '../languages/loader';
import { indentGuides } from './indentGuides';

/** Language of the body editor: the IDE's own grammars, loaded on demand. */
export type BodyLanguage = 'json' | 'javascript' | 'html' | 'xml' | 'text';

const bodyTheme = EditorView.theme({
  '&': { height: 'auto', fontSize: '13px', backgroundColor: 'transparent' },
  // Grows with the text between these bounds; past the maximum it scrolls inside.
  '.cm-scroller': { minHeight: 'var(--api-body-min, 150px)', maxHeight: 'var(--api-body-max, 420px)', overflow: 'auto', lineHeight: '1.6' },
  '.cm-content': { padding: '8px 0' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--fg-subtle)', paddingLeft: '4px' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '28px', padding: '0 10px 0 4px' },
  '.cm-placeholder': { color: 'var(--fg-placeholder)' },
  '&.cm-focused': { outline: 'none' },
});

// The response viewer fills its pane instead of growing with its text.
const fillTheme = Prec.highest(
  EditorView.theme({
    '&': { height: '100%' },
    '.cm-scroller': { minHeight: '0', maxHeight: 'none' },
  }),
);

/**
 * The request body as a small code editor: line numbers, syntax colours, bracket matching,
 * folding, undo, Tab to indent. A text field to its parent: `value` in, `onChange` out.
 */
export function BodyEditor({
  value,
  onChange,
  language,
  label = 'Request body',
  placeholder,
  readOnly = false,
  fill = false,
}: {
  value: string;
  onChange?: (text: string) => void;
  language: BodyLanguage;
  label?: string;
  placeholder?: string;
  /** A viewer (the response): folding, guides and search, no typing. */
  readOnly?: boolean;
  /** Fill the parent's height (the response pane) instead of growing with the text. */
  fill?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lang = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const v = new EditorView({
      parent,
      state: EditorState.create({
        doc: value,
        extensions: [
          // ⌘↵ and ⌘S belong to POSTMAN (send, save): leave them to it.
          Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => true }, { key: 'Mod-s', run: () => true }])),
          lineNumbers(),
          foldGutter(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          highlightSelectionMatches(),
          findWidget(),
          indentGuides,
          indentUnit.of('  '),
          EditorState.tabSize.of(2),
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...foldKeymap, ...searchKeymap, indentWithTab]),
          devliteHighlighting,
          devliteTheme,
          bodyTheme,
          placeholder ? placeholderExt(placeholder) : [],
          readOnly ? EditorState.readOnly.of(true) : [],
          fill ? fillTheme : [],
          EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
          lang.current.of([]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current?.(u.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = v;
    return () => {
      view.current = null;
      v.destroy();
    };
    // Created once; value and language are kept in step below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Changes from outside (Beautify, a pasted curl, another mode's text) replace the document.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const current = v.state.doc.toString();
    if (current !== value) v.dispatch({ changes: { from: 0, to: current.length, insert: value } });
  }, [value]);

  useEffect(() => {
    let alive = true;
    if (language === 'text') {
      view.current?.dispatch({ effects: lang.current.reconfigure([]) });
      return;
    }
    void loadLanguage(language).then((support) => {
      if (alive && support) view.current?.dispatch({ effects: lang.current.reconfigure(support) });
    });
    return () => {
      alive = false;
    };
  }, [language]);

  return <div className={`api-code ${fill ? 'api-code--fill' : ''}`} ref={host} />;
}
