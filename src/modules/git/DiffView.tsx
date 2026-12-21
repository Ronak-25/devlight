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
import { closeDiff, stage, unstage } from './gitActions';
import { useGitStore } from './gitStore';

function sideText(s: GitDiffSide): string | null {
  return typeof s === 'object' ? s.text : s === 'missing' ? '' : null;
}

function describe(s: GitDiffSide): string {
  return s === 'binary' ? 'binary file' : s === 'tooLarge' ? 'larger than 5 MB' : s === 'missing' ? 'does not exist' : '';
}

/** Side-by-side, read-only diff (CodeMirror merge view). Lazy chunk. */
export default function DiffView() {
  const target = useGitStore((s) => s.diff);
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
    const view = new MergeView({
      a: { doc: a, extensions: base() },
      b: { doc: b, extensions: base() },
      parent: el,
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
      if (e.key === 'Escape') closeDiff();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!target) return null;
  const entry = status?.entries.find((e) => e.path === target.path);
  const repo = status?.repoRoot;
  const unsupported = contents && (sideText(contents.original) === null || sideText(contents.modified) === null);

  return (
    <div className="diff-view" role="region" aria-label={`Diff of ${target.path}`}>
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
