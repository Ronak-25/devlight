import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import type { IndentInfo } from './indent';
import { devliteTheme } from './theme';
import { blameColumn, gitMarks } from './gitMarks';
import { lineNumberEvents, runMarks } from './runMarks';
import { findWidget } from './findWidget';
import { devliteHighlighting } from '../languages/highlight';
import { claudeEditor } from '../ai/editorAi';
import { bookmarkMarks } from './bookmarkMarks';
import { colorSquares } from './colors';
import { linkedTags } from './linkedTags';
import { pasteImage } from './pasteImage';
import { snippets } from './snippets';
import { stickyScroll } from './sticky';

/** Files above this size skip the most expensive per-keystroke extensions. */
export const LARGE_FILE_BYTES = 2 * 1024 * 1024;

/** Reconfigured live when the word-wrap setting changes. */
export const wrapCompartment = new Compartment();
/** Holds the language support (or the indentation-folding fallback); swapped when a grammar loads. */
export const languageCompartment = new Compartment();
/** Holds language-server features for the document; empty until a server is attached. */
export const lspCompartment = new Compartment();
/** Reconfigured live when the setting changes. */
export const stickyCompartment = new Compartment();

export interface DocConfig {
  languageId: string;
  readonly: boolean;
  large: boolean;
  indent: IndentInfo;
  wordWrap: boolean;
  sticky: boolean;
}

export function buildExtensions(cfg: DocConfig, language: Extension, lsp: Extension = []): Extension[] {
  const ext: Extension[] = [
    blameColumn(),
    runMarks(),
    bookmarkMarks(),
    lineNumbers({ domEventHandlers: lineNumberEvents }),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    // After the numbers: the marks touch the text's side, as in VS Code.
    gitMarks(),
    foldGutter(),
    languageCompartment.of(language),
    lspCompartment.of(lsp),
    devliteHighlighting,
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    // Completion sources are added per language in later phases; this provides the UI + keymap.
    autocompletion({ activateOnTyping: true }),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    findWidget(),
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      indentWithTab,
    ]),
    indentUnit.of(cfg.indent.unit),
    EditorState.tabSize.of(cfg.indent.tabSize),
    wrapCompartment.of(cfg.wordWrap ? EditorView.lineWrapping : []),
    devliteTheme,
  ];
  if (!cfg.large) ext.push(highlightSelectionMatches(), colorSquares(), stickyCompartment.of(cfg.sticky ? stickyScroll() : []));
  if (cfg.readonly) ext.push(EditorState.readOnly.of(true));
  // Claude: ⌘K inline edit and suggestions while typing (both do nothing in read-only files).
  else ext.push(pasteImage, claudeEditor(), snippets(), linkedTags());
  return ext;
}
