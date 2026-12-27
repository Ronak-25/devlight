import { useCallback, useEffect, useRef, useState } from 'react';
import { getChunks, getOriginalDoc, MergeView, unifiedMergeView, type Chunk } from '@codemirror/merge';
import { Compartment, EditorState, type Extension, type Text } from '@codemirror/state';
import { EditorView, highlightSpecialChars, lineNumbers } from '@codemirror/view';
import { gitService } from '../../services/git';
import { toIpcError } from '../../services/ipc';
import type { GitDiffContents, GitDiffSide } from '../../types/ipc';
import { docText, openFile, replaceDocText } from '../editor/editorActions';
import { devliteTheme } from '../editor/theme';
import { detectLanguageId } from '../languages/detect';
import { devliteHighlighting } from '../languages/highlight';
import { loadLanguage } from '../languages/loader';
import { applyBlock, closeDiff, closeFileHistory, discardChanges, hideDiff, refreshStatus, stage, unstage } from './gitActions';
import { claudeChangesService, historyService } from '../../services/dev';
import { keep, keepPart, refreshChanges, undo, useClaudeChanges, withBlock } from '../claudeCode/changes';
import { fsService } from '../../services/fs';
import { notify, notifyError } from '../../stores/notify';
import { useEditorStore } from '../editor/editorStore';
import { useGitStore } from './gitStore';
import { blockOf } from './blocks';
import { updateSettings, useSettingsStore } from '../settings/settingsStore';
import { PreviewSwitch } from '../markdown/MarkdownSwitch';
import { isMarkdownPath, setDiffPreview, usePreviewStore } from '../markdown/previewActions';

// Loaded the first time a changed Markdown file is shown. Not with lazy(): React holds a second
// step of loading back for 300 ms, which is most of the time to open one.
type MarkdownDiffView = typeof import('../markdown/MarkdownDiff').default;
let markdownDiff: MarkdownDiffView | null = null;

/** The changes of what is shown, to step through. */
export interface Stops {
  count: number;
  go: (index: number) => void;
}

function sideText(s: GitDiffSide): string | null {
  return typeof s === 'object' ? s.text : s === 'missing' ? '' : null;
}

function describe(s: GitDiffSide): string {
  return s === 'binary' ? 'binary file' : s === 'tooLarge' ? 'larger than 5 MB' : s === 'missing' ? 'does not exist' : '';
}

const sameSide = (a: GitDiffSide, b: GitDiffSide): boolean => (typeof a === 'object' && typeof b === 'object' ? a.text === b.text : a === b);

const normalize = (s: string): string => s.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

/**
 * Writes the working-tree file after one block was reverted in the diff (VS Code: Revert Block).
 * Refuses when the file has unsaved edits in an editor or changed on disk since the diff loaded.
 * Says whether it was written.
 */
async function writeReverted(abs: string, before: string, after: string): Promise<boolean> {
  const name = abs.slice(abs.lastIndexOf('/') + 1);
  try {
    if (useEditorStore.getState().meta[abs]?.dirty) {
      notify(`Save or undo your edits in ${name} first, then revert the block.`, 'error');
      return false;
    }
    const file = await fsService.read(abs);
    if (normalize(file.content) !== normalize(before)) {
      notify(`${name} changed on disk. The diff was reloaded; try again.`, 'error');
      return false;
    }
    await fsService.write({
      path: abs,
      content: normalize(after),
      lineEnding: file.lineEnding,
      bom: file.bom,
      expectedMtimeMs: file.mtimeMs,
    });
    return true;
  } catch (e) {
    notifyError(`Could not revert the block in ${name}`, e);
    return false;
  } finally {
    await Promise.all([refreshStatus(), refreshChanges()]);
  }
}

/** The file before Claude Code changed it, and as it is on disk. */
async function againstClaude(abs: string): Promise<GitDiffContents> {
  const [before, now] = await Promise.all([
    claudeChangesService.before(abs),
    fsService.read(abs).then(
      (f) => normalize(f.content),
      () => null,
    ),
  ]);
  return {
    original: before.kind === 'text' ? { text: normalize(before.text) } : 'missing',
    modified: now === null ? 'missing' : { text: now },
    originalLabel: 'Before Claude',
    modifiedLabel: 'Now',
  };
}

/** One kept save of a file, and the file as it is now, with what is not saved yet. */
async function againstVersion(abs: string, version: number): Promise<GitDiffContents> {
  const [original, now] = await Promise.all([
    historyService.read(abs, version),
    docText(abs) ??
      fsService.read(abs).then(
        (f) => normalize(f.content),
        () => null,
      ),
  ]);
  return {
    original: { text: original },
    modified: now === null ? 'missing' : { text: now },
    originalLabel: `Saved ${new Date(version).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`,
    modifiedLabel: 'Now',
  };
}

/** A small button beside a changed block. Without `run` the comparison handles the press itself. */
function blockButton(kind: 'stage' | 'revert', label: string, run?: (e: MouseEvent) => void): HTMLElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `diff-block__btn diff-block__${kind}`;
  b.title = label;
  b.setAttribute('aria-label', label);
  if (run) {
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.button === 0) run(e);
    });
  }
  return b;
}

/** A file's changes, read-only: side by side or in one column (CodeMirror merge). Lazy chunk. */
export default function DiffView() {
  const target = useGitStore((s) => s.diff);
  const shown = useGitStore((s) => s.diffShown);
  const status = useGitStore((s) => s.status);
  const change = useClaudeChanges((s) => (target?.claude ? s.list.find((c) => c.path === `${target.repo}/${target.path}`) : undefined));
  const claudeRev = useClaudeChanges((s) => (target?.claude ? s.rev : 0));
  const host = useRef<HTMLDivElement>(null);
  const shownFor = useRef<unknown>(null);
  const [contents, setContents] = useState<GitDiffContents | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stops, setStops] = useState<Stops | null>(null);
  const [at, setAt] = useState(0);
  const [lines, setLines] = useState<{ added: number; removed: number } | null>(null);
  const lastTop = useRef<{ target: unknown; top: number } | null>(null);
  const wantsPreview = usePreviewStore((s) => s.diff);
  const markdown = target !== null && isMarkdownPath(target.path);
  const preview = markdown && wantsPreview;
  const layout = useSettingsStore((s) => s.diffLayout);
  const [MarkdownDiff, setMarkdownDiff] = useState<MarkdownDiffView | null>(() => markdownDiff);

  useEffect(() => {
    if (!preview || MarkdownDiff) return;
    let alive = true;
    import('../markdown/MarkdownDiff').then(
      (m) => {
        markdownDiff = m.default;
        if (alive) setMarkdownDiff(() => m.default);
      },
      (e: unknown) => alive && setError(String(e)),
    );
    return () => {
      alive = false;
    };
  }, [preview, MarkdownDiff]);

  // Reload when the target changes or status says the file changed again.
  useEffect(() => {
    if (!target) return;
    let current = true;
    if (shownFor.current !== target) {
      // Another file: never its name over the old one's text.
      setContents(null);
      setStops(null);
      setLines(null);
      setAt(0);
    }
    const { commit, version } = target;
    // A commit never changes: read once.
    if (commit && shownFor.current === target) return;
    (target.claude
      ? againstClaude(`${target.repo}/${target.path}`)
      : version !== undefined
      ? againstVersion(`${target.repo}/${target.path}`, version)
      : commit
      ? gitService.commitDiff(target.repo, commit.hash, target.path, target.origPath)
      : gitService.diff(target.repo, target.path, target.origPath, target.staged, target.conflicted)
    ).then(
      (c) => {
        if (current) {
          // Any Git refresh asks again: the same text keeps the view, its place and its open folds.
          setContents((old) =>
            old && shownFor.current === target && sameSide(old.original, c.original) && sameSide(old.modified, c.modified) ? old : c,
          );
          shownFor.current = target;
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
  }, [target, status, claudeRev]);

  useEffect(() => {
    const el = host.current;
    if (!el || !contents || !target || preview) return;
    const a = sideText(contents.original);
    const b = sideText(contents.modified);
    if (a === null || b === null) return;
    // Blocks can be reverted only where the right side is the file itself (Index ↔ Working tree).
    const { repo } = target;
    const live = !target.commit && !target.conflicted && target.version === undefined;
    const bothText = typeof contents.original === 'object' && typeof contents.modified === 'object' && Boolean(repo);
    const canStage = live && bothText;
    const canRevert =
      live && !target.staged && typeof contents.original === 'object' && typeof contents.modified === 'object' && Boolean(repo);
    const abs = `${repo ?? ''}/${target.path}`;
    const language = new Compartment();
    const base = (): Extension[] => [
      lineNumbers(),
      highlightSpecialChars(),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      // Both sides stay whole at any width; the merge view keeps their lines level.
      EditorView.lineWrapping,
      devliteTheme,
      devliteHighlighting,
      language.of([]),
    ];
    const onRevert = EditorView.updateListener.of((u) => {
      if (u.docChanged && u.transactions.some((tr) => tr.isUserEvent('revert'))) {
        void writeReverted(abs, u.startState.doc.toString(), u.state.doc.toString()).then((written) => {
          // Not written: show the file as it is again.
          if (!written) setContents((c) => (c === contents ? { ...c } : c));
        });
      }
    });
    const docs = (): { a: Text; b: Text; chunks: readonly Chunk[] } =>
      split
        ? { a: split.a.state.doc, b: split.b.state.doc, chunks: split.chunks }
        : { a: getOriginalDoc(editor.state), b: editor.state.doc, chunks: getChunks(editor.state)?.chunks ?? [] };
    const stageBlock = (index: number): void => {
      const { a: old, b: now, chunks } = docs();
      const chunk = chunks[index];
      if (!chunk) return;
      if (target.claude) void keepPart(abs, withBlock(old.toString(), now.toString(), chunk)).catch((e: unknown) => notifyError('Could not keep the change', e));
      else void applyBlock(target, blockOf(chunk, old, now));
    };
    const revertLabel = target.claude ? 'Undo This Change' : 'Revert Block';
    const stageLabel = target.claude ? 'Keep This Change' : target.staged ? 'Unstage Block' : 'Stage Block';
    const collapseUnchanged = { margin: 3, minSize: 6 };
    const common = { highlightChanges: true, gutter: true, collapseUnchanged };
    let split: MergeView | null = null;
    let editor: EditorView;
    if (layout === 'split') {
      split = new MergeView({
        a: { doc: a, extensions: base() },
        b: { doc: b, extensions: canRevert ? [base(), onRevert] : base() },
        parent: el,
        ...(canStage
          ? {
              revertControls: 'a-to-b' as const,
              renderRevertControl: () => {
                const box = document.createElement('div');
                box.className = 'diff-block';
                box.append(
                  blockButton('stage', stageLabel, () => stageBlock(Number(box.dataset['chunk']))),
                  ...(canRevert ? [blockButton('revert', revertLabel)] : []),
                );
                return box;
              },
            }
          : {}),
        ...common,
      });
      editor = split.b;
    } else {
      editor = new EditorView({
        parent: el,
        doc: b,
        extensions: [
          base(),
          canRevert ? onRevert : [],
          unifiedMergeView({
            original: a,
            ...common,
            mergeControls: canStage
              ? (type, action) => {
                  if (type === 'reject') return canRevert ? blockButton('revert', revertLabel, action) : document.createElement('span');
                  const button = blockButton('stage', stageLabel, () => {
                    const pos = editor.posAtDOM(button);
                    stageBlock(docs().chunks.findIndex((c) => c.fromB <= pos && c.endB >= pos));
                  });
                  return button;
                }
              : false,
          }),
        ],
      });
    }
    // Read again after an edit or a revert: the same place, not back to the top.
    if (lastTop.current?.target === target) el.scrollTop = lastTop.current.top;
    lastTop.current = { target, top: el.scrollTop };
    const onScroll = (): void => {
      lastTop.current = { target, top: el.scrollTop };
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const { a: docA, b: docB, chunks } = docs();
    const count = (doc: Text, from: number, to: number): number => (to > from ? doc.lineAt(Math.min(to - 1, doc.length)).number - doc.lineAt(from).number + 1 : 0);
    let added = 0;
    let removed = 0;
    for (const c of chunks) {
      added += count(docB, c.fromB, c.toB);
      removed += count(docA, c.fromA, c.toA);
    }
    setLines({ added, removed });
    setStops({
      count: chunks.length,
      go: (i) => {
        const c = docs().chunks[i];
        if (c) editor.dispatch({ effects: EditorView.scrollIntoView(Math.min(c.fromB, editor.state.doc.length), { y: 'center' }) });
      },
    });
    // Grammar loads lazily (same chunks as the editor).
    let alive = true;
    const id = detectLanguageId(target.path, b.split('\n', 1)[0] ?? '');
    void loadLanguage(id).then((support) => {
      if (!alive || !support) return;
      for (const v of split ? [split.a, split.b] : [editor]) v.dispatch({ effects: language.reconfigure(support) });
    });
    return () => {
      alive = false;
      el.removeEventListener('scroll', onScroll);
      (split ?? editor).destroy();
    };
  }, [contents, target, preview, layout]);

  const onStops = useCallback((s: Stops) => {
    setStops(s);
    setAt(0);
  }, []);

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
  const { repo } = target;
  // Only the repository shown has a status to act on.
  const entry = !target.commit && !target.claude && target.version === undefined && status?.repoRoot === repo ? status?.entries.find((e) => e.path === target.path) : undefined;
  const unsupported = contents && (sideText(contents.original) === null || sideText(contents.modified) === null);

  const step = (by: number): void => {
    if (!stops) return;
    const next = Math.max(0, Math.min(stops.count - 1, at + by));
    setAt(next);
    stops.go(next);
  };
  const show = (page: boolean): void => {
    if (page === preview) return;
    // The two count their changes differently: start again at the first.
    setStops(null);
    setAt(0);
    setDiffPreview(page);
  };
  const before = contents ? sideText(contents.original) : null;
  const after = contents ? sideText(contents.modified) : null;

  return (
    <div className="diff-view" role="region" aria-label={`Diff of ${target.path}`} hidden={!shown}>
      <header className="diff-view__header">
        {markdown ? (
          <PreviewSwitch
            preview={preview}
            onPreview={() => show(true)}
            onSource={() => show(false)}
            previewTitle="The page as it reads, with the changes marked"
            sourceTitle="The text of both versions, side by side"
          />
        ) : null}
        <span className="diff-view__name" title={target.origPath ? `${target.origPath} → ${target.path}` : target.path}>
          <strong>{target.path.slice(target.path.lastIndexOf('/') + 1)}</strong>
          <span className="diff-view__dir">
            {target.commit
              ? target.commit.subject
              : target.origPath ? `was ${target.origPath}` : target.path.slice(0, Math.max(0, target.path.lastIndexOf('/')))}
          </span>
        </span>
        {contents ? (
          <span className="diff-view__sides">
            {contents.original === 'missing'
              ? 'New file'
              : contents.modified === 'missing'
                ? 'Deleted'
                : `${contents.originalLabel} ↔ ${contents.modifiedLabel}`}
          </span>
        ) : null}
        {lines && !preview && !unsupported ? (
          <span className="diff-view__lines" title={`${lines.added} lines added, ${lines.removed} removed`}>
            <span className="is-added">+{lines.added}</span> <span className="is-removed">−{lines.removed}</span>
          </span>
        ) : null}
        <span className="scm__spacer" />
        {stops && stops.count > 0 && !unsupported ? (
          <span className="diff-view__steps" role="group" aria-label="Changes">
            <button type="button" className="icon-btn diff-view__prev" title="Previous change" aria-label="Previous change" disabled={at <= 0} onClick={() => step(-1)} />
            <span className="diff-view__at">
              {Math.min(at, stops.count - 1) + 1} of {stops.count}
            </span>
            <button type="button" className="icon-btn diff-view__next" title="Next change" aria-label="Next change" disabled={at >= stops.count - 1} onClick={() => step(1)} />
          </span>
        ) : null}
        {!preview && !unsupported ? (
          <button
            type="button"
            className={`icon-btn diff-view__layout is-${layout}`}
            title={layout === 'split' ? 'Show in one column' : 'Show side by side'}
            aria-label={layout === 'split' ? 'Show in one column' : 'Show side by side'}
            onClick={() => updateSettings({ diffLayout: layout === 'split' ? 'unified' : 'split' })}
          />
        ) : null}
        {target.version !== undefined && before !== null && before !== after ? (
          <button
            type="button"
            className="btn btn--small"
            title="Puts this version in the editor; ⌘Z takes it back"
            onClick={() => {
              void replaceDocText(`${repo}/${target.path}`, before);
              closeDiff();
              closeFileHistory();
            }}
          >
            Restore This Version
          </button>
        ) : null}
        {change ? (
          <>
            <button type="button" className="btn btn--small" title="Keep every change Claude made in this file" onClick={() => void keep([change]).then(closeDiff)}>
              Keep File
            </button>
            <button type="button" className="btn btn--small diff-view__discard" disabled={change.before === 'none'} onClick={() => void undo([change]).then(() => !useClaudeChanges.getState().list.some((c) => c.path === change.path) && closeDiff())}>
              Undo File
            </button>
          </>
        ) : null}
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
          className="btn btn--small diff-view__open"
          disabled={!repo || contents?.modified === 'missing'}
          onClick={() => {
            if (repo) void openFile(`${repo}/${target.path}`);
            closeDiff();
          }}
        >
          Open File
        </button>
        <button type="button" className="icon-btn diff-view__close" title="Close (Esc)" aria-label="Close" onClick={closeDiff} />
      </header>
      {error ? <p className="pad error-text">{error}</p> : null}
      {unsupported && contents ? (
        <p className="pad muted">
          Cannot show this diff: {contents.originalLabel} {describe(contents.original)}
          {describe(contents.original) && describe(contents.modified) ? '; ' : ' '}
          {describe(contents.modified) ? `${contents.modifiedLabel} ${describe(contents.modified)}` : ''}.
        </p>
      ) : null}
      {MarkdownDiff && preview && !unsupported && contents && before !== null && after !== null ? (
        <MarkdownDiff
          before={before}
          after={after}
          path={repo && contents.modified !== 'missing' && !target.commit ? `${repo}/${target.path}` : null}
          onStops={onStops}
        />
      ) : null}
      <div className="diff-view__body" ref={host} hidden={preview} />
    </div>
  );
}
