import { formatDocument, loadLsp } from '../lsp/lspEntry';
import { bundledParser } from '../format/formatLanguages';
import { useLspStore, type ServerState } from '../lsp/lspStore';
import { useEditorStore } from './editorStore';
import { enableHighlighting } from './editorApi';
import { setLanguagePicker } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';

/** Status-bar items for the focused editor: position, indentation, encoding, line endings. */
const LSP_STATE: Record<ServerState, string> = {
  starting: 'Language server starting',
  ready: 'Language server running',
  missing: 'Language server not installed (syntax highlighting only)',
  crashed: 'Language server stopped after errors',
  stopped: 'Language server stopped',
};

export function EditorStatus() {
  const cursor = useEditorStore((s) => s.cursor);
  const meta = useEditorStore((s) => {
    const path = s.panes[s.focused]?.active;
    return path ? s.meta[path] : undefined;
  });
  const previewOpen = useLayoutStore((s) => s.visible.right && s.rightView === 'preview');
  const server = useLspStore((s) => (meta ? s.docServers[meta.path] : undefined));
  const progress = useLspStore((s) => Object.values(s.progress)[0]);
  if (!meta || meta.image) return null;
  const indent = meta.indent.unit === '\t' ? 'Tab Size: 4' : `Spaces: ${meta.indent.unit.length}`;
  return (
    <div className="statusbar__right">
      {meta.readonly ? <span className="badge">Read-only</span> : null}
      {meta.languageId === 'markdown' && !previewOpen ? (
        <button
          type="button"
          className="statusbar__item"
          title="Open the Markdown preview beside the editor"
          onClick={() => useLayoutStore.getState().showRight('preview')}
        >
          Preview to the Side
        </button>
      ) : null}
      {!meta.readonly && (bundledParser(meta.languageId) || server?.state === 'ready') ? (
        <button type="button" className="statusbar__item statusbar__format" title="Format Document (⇧⌥F)" onClick={() => void formatDocument()}>
          Format
        </button>
      ) : null}
      {progress ? <span className="muted">{progress}</span> : null}
      {server ? (
        <button
          type="button"
          className={`statusbar__item statusbar__lsp is-${server.state}`}
          title={`${LSP_STATE[server.state]}${server.detail ? `\n${server.detail}` : ''}${server.state === 'missing' ? '' : '\nClick to restart'}`}
          onClick={() => {
            if (server.state !== 'missing') void loadLsp().then((m) => m.restartServerFor(meta.path));
          }}
        >
          {server.serverId}
          {server.state === 'starting' ? '…' : ''}
        </button>
      ) : null}
      {meta.highlighting === 'off' ? (
        <button
          type="button"
          className="statusbar__item badge"
          title="Syntax highlighting is off by default for files over 2 MB"
          onClick={() => enableHighlighting(meta.path)}
        >
          Large file · Enable highlighting
        </button>
      ) : meta.large ? (
        <span className="badge" title="Some features are off for files over 2 MB">
          Large file
        </span>
      ) : null}
      {cursor ? (
        <span>
          Ln {cursor.line}, Col {cursor.col}
          {cursor.selectedChars > 0 ? ` (${cursor.selectedChars} selected)` : ''}
          {cursor.selections > 1 ? ` · ${cursor.selections} cursors` : ''}
        </span>
      ) : null}
      <span>{indent}</span>
      <span>{meta.bom ? 'UTF-8 with BOM' : 'UTF-8'}</span>
      <span>{meta.lineEnding === 'crlf' ? 'CRLF' : 'LF'}</span>
      <button
        type="button"
        className="statusbar__item"
        title="Change language mode"
        onClick={() => setLanguagePicker(true)}
      >
        {meta.languageName}
        {meta.highlighting === 'loading' ? ' …' : meta.highlighting === 'failed' ? ' (failed to load)' : ''}
      </button>
    </div>
  );
}
