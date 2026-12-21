import { useEffect, useRef, useState } from 'react';
import { MergeView } from '@codemirror/merge';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, highlightSpecialChars, lineNumbers } from '@codemirror/view';
import { gitService } from '../../services/git';
import { toIpcError } from '../../services/ipc';
import type { GitDiffContents, GitDiffSide } from '../../types/ipc';
import { openFile } from '../editor/editorActions';
import { devliteTheme } from '../editor/theme';
import { detectLanguageId } from '../languages/detect';
import { devliteHighlighting } from '../languages/highlight';
import { loadLanguage } from '../languages/loader';
import { closeDiff, discardChanges, hideDiff, refreshStatus, stage, unstage } from './gitActions';
import { fsService } from '../../services/fs';
import { notify, notifyError } from '../../stores/notify';
import { useEditorStore } from '../editor/editorStore';
import { useGitStore } from './gitStore';

function sideText(s: GitDiffSide): string | null {
  return typeof s === 'object' ? s.text : s === 'missing' ? '' : null;
}

function describe(s: GitDiffSide): string {
  return s === 'binary' ? 'binary file' : s === 'tooLarge' ? 'larger than 5 MB' : s === 'missing' ? 'does not exist' : '';
}

const normalize = (s: string): string => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

/**
 * Writes the working-tree file after one block was reverted in the diff (VS Code: Revert Block).
 * Refuses when the file has unsaved edits in an editor or changed on disk since the diff loaded.
 */
async function writeReverted(abs: string, before: string, after: string): Promise<void> {
  const name = abs.slice(abs.lastIndexOf('/') + 1);
  try {
    if (useEditorStore.getState().meta[abs]?.dirty) {
      notify(`Save or undo your edits in ${name} first, then revert the block.`, 'error');
      return;
    }
    const file = await fsService.read(abs);
    if (normalize(file.content) !== normalize(before)) {
      notify(`${name} changed on disk. The diff was reloaded; try again.`, 'error');
      return;
    }
    await fsService.write({
      path: abs,
      content: normalize(after),
      lineEnding: file.lineEnding,
      bom: file.bom,
      expectedMtimeMs: file.mtimeMs,
    });
  } catch (e) {
    notifyError(`Could not revert the block in ${name}`, e);
  } finally {
    await refreshStatus();
  }
}

function revertButton(): HTMLElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'diff-revert';
  b.title = 'Revert Block';
  b.setAttribute('aria-label', 'Revert Block');
  return b;
}

/** Side-by-side, read-only diff (CodeMirror merge view). Lazy chunk. */
export default function DiffView() {
  const target = useGitStore((s) => s.diff);
  const shown = useGitStore((s) => s.diffShown);
  const status = useGitStore((s) => s.status);
  const host = useRef<HTMLDivElement>(null);
  const [contents, setContents] = useState<GitDiffContents | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Reload when the target changes or status says the file changed again.
  useEffect(() => {
    if (!target) return;
    let current = true;
    gitService.diff(target.path, target.origPath, target.staged, target.conflicted).then(
      (c) => {
        if (current) {
          setContents(c);
          setError(null);
        }
      },
      (e: unknown) => {
        if (current) setError(toIpcError(e).message);
      },
    );
    return () => {
      current = false;
    };
  }, [target, status]);

  useEffect(() => {
    const el = host.current;
    if (!el || !contents || !target) return;
    const a = sideText(contents.original);
    const b = sideText(contents.modified);
    if (a === null || b === null) return;
    // Blocks can be reverted only where the right side is the file itself (Index ↔ Working tree).
    const repo = useGitStore.getState().status?.repoRoot;
    const canRevert =
      !target.staged && !target.conflicted && typeof contents.original === 'object' && typeof contents.modified === 'object' && Boolean(repo);
    const abs = `${repo ?? ''}/${target.path}`;
    const language = new Compartment();
    const base = (): Extension[] => [
      lineNumbers(),
      highlightSpecialChars(),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      devliteTheme,
      devliteHighlighting,
      language.of([]),
    ];
    const onRevert = EditorView.updateListener.of((u) => {
      if (u.docChanged && u.transactions.some((tr) => tr.isUserEvent('revert'))) {
        void writeReverted(abs, u.startState.doc.toString(), u.state.doc.toString());
      }
    });
    const view = new MergeView({
      a: { doc: a, extensions: base() },
      b: { doc: b, extensions: canRevert ? [base(), onRevert] : base() },
      parent: el,
      ...(canRevert ? { revertControls: 'a-to-b' as const, renderRevertControl: revertButton } : {}),
      highlightChanges: true,
      gutter: true,
      collapseUnchanged: { margin: 3, minSize: 6 },
    });
    // Grammar loads lazily (same chunks as the editor).
    let alive = true;
    const id = detectLanguageId(target.path, b.split('\n', 1)[0] ?? '');
    void loadLanguage(id).then((support) => {
      if (!alive || !support) return;
      for (const v of [view.a, view.b]) v.dispatch({ effects: language.reconfigure(support) });
    });
    return () => {
      alive = false;
      view.destroy();
    };
  }, [contents, target]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && useGitStore.getState().diffShown) closeDiff();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Opening or switching to a file (Explorer, Quick Open, search…) puts that file in front.
  useEffect(
    () =>
      useEditorStore.subscribe((s, prev) => {
        if (s.panes.some((p, i) => p.active !== prev.panes[i]?.active)) hideDiff();
      }),
    [],
  );

  if (!target) return null;
  const entry = status?.entries.find((e) => e.path === target.path);
  const repo = status?.repoRoot;
  const unsupported = contents && (sideText(contents.original) === null || sideText(contents.modified) === null);

  return (
    <div className="diff-view" role="region" aria-label={`Diff of ${target.path}`} hidden={!shown}>
      <header className="diff-view__header">
        <strong title={target.path}>{target.origPath ? `${target.origPath} → ${target.path}` : target.path}</strong>
        {contents ? (
          <span className="muted">
            {contents.originalLabel} ↔ {contents.modifiedLabel}
          </span>
        ) : null}
        <span className="scm__spacer" />
        {entry ? (
          <button
            type="button"
            className="btn btn--small"
            onClick={() => void (target.staged ? unstage([entry]) : stage([entry]))}
          >
            {target.staged ? 'Unstage File' : 'Stage File'}
          </button>
        ) : null}
        {entry && !target.staged && !target.conflicted ? (
          <button
            type="button"
            className="btn btn--small diff-view__discard"
            title="Discard all changes in this file"
            onClick={() => void discardChanges([entry])}
          >
            Discard File
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn--small"
          disabled={!repo || contents?.modified === 'missing'}
          onClick={() => {
            if (repo) void openFile(`${repo}/${target.path}`);
            closeDiff();
          }}
        >
          Open File
        </button>
        <button type="button" className="icon-btn" title="Close (Esc)" onClick={closeDiff}>
          ✕
        </button>
      </header>
      {error ? <p className="pad error-text">{error}</p> : null}
      {unsupported && contents ? (
        <p className="pad muted">
          Cannot show this diff: {contents.originalLabel} {describe(contents.original)}
          {describe(contents.original) && describe(contents.modified) ? '; ' : ' '}
          {describe(contents.modified) ? `${contents.modifiedLabel} ${describe(contents.modified)}` : ''}.
        </p>
      ) : null}
      <div className="diff-view__body" ref={host} />
    </div>
  );
}
