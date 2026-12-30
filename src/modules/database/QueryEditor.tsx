import { useEffect, useRef } from 'react';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching } from '@codemirror/language';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, placeholder } from '@codemirror/view';
import { devliteTheme } from '../editor/theme';
import { devliteHighlighting } from '../languages/highlight';
import { loadLanguage } from '../languages/loader';

interface Props {
  /** Remounts the editor (one per connection, and for a query from the history). */
  docKey: string;
  value: string;
  language: string;
  hint: string;
  onChange: (text: string) => void;
  onRun: () => void;
}

/** Small CodeMirror editor for the query box. Mod-Enter runs. */
export function QueryEditor({ docKey, value, language, hint, onChange, onRun }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onChange, onRun });
  handlers.current = { onChange, onRun };
  const initial = useRef(value);
  initial.current = value;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const lang = new Compartment();
    const view = new EditorView({
      parent: el,
      state: EditorState.create({
        doc: initial.current,
        extensions: [
          lineNumbers(),
          history(),
          bracketMatching(),
          placeholder(hint),
          keymap.of([
            { key: 'Mod-Enter', run: () => (handlers.current.onRun(), true), preventDefault: true },
            ...defaultKeymap,
            ...historyKeymap,
            indentWithTab,
          ]),
          devliteTheme,
          devliteHighlighting,
          lang.of([]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) handlers.current.onChange(u.state.doc.toString());
          }),
        ],
      }),
    });
    let alive = true;
    void loadLanguage(language).then((support) => {
      if (alive && support) view.dispatch({ effects: lang.reconfigure(support) });
    });
    return () => {
      alive = false;
      view.destroy();
    };
    // One editor per connection; the text lives in the store.
  }, [docKey, language, hint]);

  return <div className="db__editor" ref={host} />;
}
