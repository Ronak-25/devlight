/**
 * The subset of LSP 3.17 types DevLite uses, plus position/URI conversions.
 * Positions are UTF-16 code units (the LSP default), which is also what CodeMirror counts.
 */
import type { ChangeSet, Text } from '@codemirror/state';

export interface Position {
  line: number;
  character: number;
}
export interface Range {
  start: Position;
  end: Position;
}
export interface Location {
  uri: string;
  range: Range;
}
export interface LocationLink {
  targetUri: string;
  targetRange: Range;
  targetSelectionRange: Range;
}
export interface TextEdit {
  range: Range;
  newText: string;
}
export interface InsertReplaceEdit {
  newText: string;
  insert: Range;
  replace: Range;
}
export interface MarkupContent {
  kind: 'plaintext' | 'markdown';
  value: string;
}
export type MarkedString = string | { language: string; value: string };

export interface CompletionItem {
  label: string;
  kind?: number;
  detail?: string;
  documentation?: string | MarkupContent;
  sortText?: string;
  filterText?: string;
  insertText?: string;
  textEdit?: TextEdit | InsertReplaceEdit;
  additionalTextEdits?: TextEdit[];
  deprecated?: boolean;
  tags?: number[];
}
export interface CompletionList {
  isIncomplete: boolean;
  items: CompletionItem[];
}
export interface Hover {
  contents: MarkupContent | MarkedString | MarkedString[];
  range?: Range;
}
export interface SignatureHelp {
  signatures: Array<{
    label: string;
    documentation?: string | MarkupContent;
    parameters?: Array<{ label: string | [number, number]; documentation?: string | MarkupContent }>;
    activeParameter?: number;
  }>;
  activeSignature?: number;
  activeParameter?: number;
}
export interface Diagnostic {
  range: Range;
  severity?: 1 | 2 | 3 | 4;
  code?: string | number;
  source?: string;
  message: string;
  /** The server's own, handed back when asking for fixes. */
  data?: unknown;
}
export interface TextDocumentEdit {
  textDocument: { uri: string; version?: number | null };
  edits: TextEdit[];
}
export interface WorkspaceEdit {
  changes?: Record<string, TextEdit[]>;
  /** Those with a `kind` create, rename or delete a file. */
  documentChanges?: Array<TextDocumentEdit | { kind: string }>;
}
export interface Command {
  title: string;
  command: string;
  arguments?: unknown[];
}
export interface CodeAction {
  title: string;
  kind?: string;
  isPreferred?: boolean;
  disabled?: { reason: string };
  edit?: WorkspaceEdit;
  command?: Command;
  data?: unknown;
}
export interface PublishDiagnosticsParams {
  uri: string;
  version?: number;
  diagnostics: Diagnostic[];
}
export interface TextDocumentContentChangeEvent {
  range?: Range;
  text: string;
}

export interface ServerCapabilities {
  textDocumentSync?: number | { openClose?: boolean; change?: number; save?: boolean | { includeText?: boolean } };
  completionProvider?: { triggerCharacters?: string[]; resolveProvider?: boolean };
  hoverProvider?: boolean | object;
  signatureHelpProvider?: { triggerCharacters?: string[]; retriggerCharacters?: string[] };
  definitionProvider?: boolean | object;
  referencesProvider?: boolean | object;
  documentFormattingProvider?: boolean | object;
  documentSymbolProvider?: boolean | object;
  renameProvider?: boolean | { prepareProvider?: boolean };
  codeActionProvider?: boolean | { resolveProvider?: boolean };
  positionEncoding?: string;
}

/** JSON-RPC message as received from a server. */
export interface RpcMessage {
  jsonrpc: '2.0';
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const TextDocumentSyncKind = { None: 0, Full: 1, Incremental: 2 } as const;

// ---------------------------------------------------------------------------------------------
// URIs

/** `/a b/c#.ts` → `file:///a%20b/c%23.ts`. */
export function pathToUri(path: string): string {
  const normalized = path.replace(/\\/g, '/');
  const withRoot = normalized.startsWith('/') ? normalized : `/${normalized}`;
  return `file://${withRoot.split('/').map(encodeURIComponent).join('/').replace(/^\/([A-Za-z])%3A/, '/$1:')}`;
}

/** `file:///a%20b/c.ts` → `/a b/c.ts`; null for other schemes (jdt://, untitled:…). */
export function uriToPath(uri: string): string | null {
  if (!uri.startsWith('file://')) return null;
  let rest = uri.slice('file://'.length);
  // `file://localhost/x` is the same as `file:///x`.
  if (!rest.startsWith('/')) rest = rest.slice(rest.indexOf('/'));
  try {
    const decoded = decodeURIComponent(rest);
    return /^\/[A-Za-z]:\//.test(decoded) ? decoded.slice(1) : decoded;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Positions

export function offsetToPosition(doc: Text, offset: number): Position {
  const pos = Math.max(0, Math.min(offset, doc.length));
  const line = doc.lineAt(pos);
  return { line: line.number - 1, character: pos - line.from };
}

/** Clamped: servers can send positions past the end of a line or the document. */
export function positionToOffset(doc: Text, p: Position): number {
  if (p.line < 0) return 0;
  if (p.line >= doc.lines) return doc.length;
  const line = doc.line(p.line + 1);
  return Math.min(line.from + Math.max(0, p.character), line.to);
}

/**
 * Converts a (possibly composed) change set into LSP incremental changes. Ranges are in the
 * coordinates of `before`; the events are listed from the end of the document backwards, so
 * applying them in order never shifts a range that is still to come.
 */
export function toContentChanges(changes: ChangeSet, before: Text): TextDocumentContentChangeEvent[] {
  const out: TextDocumentContentChangeEvent[] = [];
  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    out.push({
      range: { start: offsetToPosition(before, fromA), end: offsetToPosition(before, toA) },
      text: inserted.toString(),
    });
  });
  return out.reverse();
}

/** TextEdits (all relative to the same document) → CodeMirror changes. */
export function textEditsToChanges(doc: Text, edits: readonly TextEdit[]): Array<{ from: number; to: number; insert: string }> {
  return edits
    .map((e) => ({ from: positionToOffset(doc, e.range.start), to: positionToOffset(doc, e.range.end), insert: e.newText }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
}

// ---------------------------------------------------------------------------------------------
// Language ids

const LSP_LANGUAGE_IDS: Readonly<Record<string, string>> = {
  jsx: 'javascriptreact',
  tsx: 'typescriptreact',
  shell: 'shellscript',
  csharp: 'csharp',
  postgresql: 'sql',
  mysql: 'sql',
  sqlite: 'sql',
};

/** DevLite language id → LSP `languageId`. */
export function lspLanguageId(devliteId: string): string {
  return LSP_LANGUAGE_IDS[devliteId] ?? devliteId;
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Text of a hover / documentation value; `code` blocks are kept as fenced blocks. */
export function markupToText(value: Hover['contents'] | CompletionItem['documentation'] | undefined): string {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((v) => markupToText(v)).filter(Boolean).join('\n\n');
  if ('kind' in value) return value.value;
  return '```' + value.language + '\n' + value.value + '\n```';
}
