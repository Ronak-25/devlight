/**
 * Works out the Git marks of the files in view: 250 ms after an edit, when a tab comes to the
 * front, and when Git's state changes. Files behind other tabs cost nothing until shown.
 */
import { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { gitService } from '../../services/git';
import { openContextMenu } from '../../components/ContextMenu';
import { notify, notifyError } from '../../stores/notify';
import type { GitLineAuthor } from '../../types/ipc';
import { isWithin } from '../../utils/path';
import { copyText } from '../../utils/system';
import { openCommitOnGithub, openLineOnGithub } from '../git/account';
import { applyBlock, openDiff, openFileHistory, openGraph } from '../git/gitActions';
import { blockOf } from '../git/blocks';
import { repoOf, useGitStore } from '../git/gitStore';
import { usePreviewStore } from '../markdown/previewActions';
import { useSettingsStore } from '../settings/settingsStore';
import { findConflicts } from './conflicts';
import { saveDoc, updateDocPanes } from './editorActions';
import { useEditorStore } from './editorStore';
import { hasConflicts, isChangedLine, setBlame, setChanges, setConflicts, setLineNote, setMarkActions, type LineNote } from './gitMarks';
import { docs, onDocEvent, shown, views } from './registry';

const EDIT_PAUSE_MS = 250;
const AUTHOR_PAUSE_MS = 500;

interface BaseText {
  oid: string | null;
  text: Text | null;
  /** Git's state it was read in. */
  seen: number;
}

/** The staged text of the open files, until each closes. */
const bases = new Map<string, BaseText>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Files whose marks are drawn: only these need clearing. */
const marked = new Set<string>();
let gitState = 0;
let merge: typeof import('@codemirror/merge') | null = null;

const inView = (path: string): boolean => [...shown.values()].includes(path) || useEditorStore.getState().panes.some((p) => p.active === path);

function schedule(path: string, wait: number): void {
  clearTimeout(timers.get(path));
  timers.set(
    path,
    setTimeout(() => {
      timers.delete(path);
      void work(path).catch(() => undefined); // only a hint: the file itself is fine
    }, wait),
  );
}

const relative = (path: string): { repo: string; rel: string } | null => {
  const repo = repoOf(useGitStore.getState().repos, path);
  return repo ? { repo: repo.root, rel: path.slice(repo.root.length + 1) } : null;
};

async function baseOf(path: string): Promise<Text | null> {
  const at = relative(path);
  if (!at) return null;
  const had = bases.get(path);
  if (had && had.seen === gitState) return had.text;
  const seen = gitState;
  const got = await gitService.base(at.repo, at.rel, had?.oid ?? null);
  if (!docs.has(path)) return null;
  const next: BaseText =
    got.kind === 'same' && had
      ? { ...had, seen }
      : got.kind === 'text'
        ? { oid: got.oid, text: Text.of(got.text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)), seen }
        : { oid: null, text: null, seen };
  bases.set(path, next);
  return next.text;
}

async function work(path: string): Promise<void> {
  const rec = docs.get(path);
  if (!rec || rec.config.large || !inView(path)) return;
  if (!hasConflicts(rec.latest)) {
    // Appeared in the text (a merge in the terminal, a paste): the field keeps itself up from here.
    const found = findConflicts(rec.latest.doc);
    if (found.length > 0) updateDocPanes(path, () => ({ effects: setConflicts.of(found) }));
  }
  const base = await baseOf(path);
  const { doc } = rec.latest;
  if (!base || base.eq(doc)) {
    if (marked.delete(path)) updateDocPanes(path, () => ({ effects: setChanges.of(null) }));
    return;
  }
  merge ??= await import('@codemirror/merge');
  if (docs.get(path) !== rec) return;
  if (rec.latest.doc !== doc) {
    schedule(path, EDIT_PAUSE_MS); // edited meanwhile
    return;
  }
  const chunks = merge.Chunk.build(base, doc, { scanLimit: 500, timeout: 100 });
  marked.add(path);
  updateDocPanes(path, () => ({ effects: setChanges.of({ chunks, base }) }));
}

// ---- who last changed the line --------------------------------------------------------------------

let authorTimer: ReturnType<typeof setTimeout> | undefined;
/** Answers for one version of one file. */
let known: { path: string; doc: Text; seen: number; lines: Map<number, GitLineAuthor | null> } | null = null;

const STEPS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ['year', 31_557_600],
  ['month', 2_629_800],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
];
let relativeTime: Intl.RelativeTimeFormat | null = null;

export function ago(unix: number, now = Date.now() / 1000): string {
  relativeTime ??= new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const s = Math.max(0, now - unix);
  for (const [unit, size] of STEPS) if (s >= size) return relativeTime.format(-Math.floor(s / size), unit);
  return 'just now';
}

function focusedView(): { path: string; view: EditorView } | null {
  const s = useEditorStore.getState();
  const path = s.panes[s.focused]?.active;
  const view = views.get(s.focused);
  return path && view && shown.get(s.focused) === path ? { path, view } : null;
}

function scheduleAuthor(): void {
  clearTimeout(authorTimer);
  if (!useSettingsStore.getState().lineAuthor) return;
  authorTimer = setTimeout(() => void author().catch(() => undefined), AUTHOR_PAUSE_MS);
}

const about = (who: GitLineAuthor): string =>
  `${who.author}, ${new Date(who.time * 1000).toLocaleString()}\n${who.summary}\n${who.hash.slice(0, 7)}: click to see what it changed in this file, right-click for more`;

function showCommit(repo: string, who: GitLineAuthor): void {
  openDiff({ repo, path: who.path, origPath: who.origPath, staged: false, conflicted: false, commit: { hash: who.hash, subject: who.summary } });
}

function commitMenu(x: number, y: number, git: { repo: string; rel: string }, who: GitLineAuthor): void {
  openContextMenu(x, y, [
    { heading: `${who.hash.slice(0, 7)} · ${who.author}` },
    { label: 'What It Changed Here', run: () => showCommit(git.repo, who) },
    { label: 'Show in Git Graph', run: () => openGraph(who.hash) },
    { label: 'File History', run: () => openFileHistory(`${git.repo}/${git.rel}`) },
    'separator',
    { label: 'Open Commit on GitHub', run: () => void openCommitOnGithub(git.repo, who.hash) },
    { label: 'Copy Commit ID', run: () => copyText(who.hash, 'the commit ID') },
  ]);
}

// ---- who last changed every line ------------------------------------------------------------------

/** Files that show their authors; a file forgets it when it closes. */
const blamed = new Set<string>();
const blameTimers = new Map<string, ReturnType<typeof setTimeout>>();
const BLAME_PAUSE_MS = 900;

export const isBlamed = (path: string): boolean => blamed.has(path);

export function toggleBlame(path: string): void {
  if (blamed.delete(path)) {
    updateDocPanes(path, () => ({ effects: setBlame.of(null) }));
    return;
  }
  const rec = docs.get(path);
  if (!rec || !relative(path)) {
    notify('This file is not in a Git repository.');
    return;
  }
  if (rec.config.large) {
    notify('This file is too large to show its authors.');
    return;
  }
  blamed.add(path);
  void drawBlame(path, true);
}

function scheduleBlame(path: string, wait: number): void {
  if (!blamed.has(path)) return;
  clearTimeout(blameTimers.get(path));
  blameTimers.set(
    path,
    setTimeout(() => {
      blameTimers.delete(path);
      void drawBlame(path, false);
    }, wait),
  );
}

async function drawBlame(path: string, asked: boolean): Promise<void> {
  const rec = docs.get(path);
  const git = relative(path);
  if (!rec || !git || !blamed.has(path) || !inView(path)) return;
  const { doc } = rec.latest;
  try {
    const authors = await gitService.blameFile(git.repo, git.rel, doc.eq(rec.saved) ? null : doc.toString());
    if (docs.get(path) !== rec || !blamed.has(path)) return;
    // Edited meanwhile: that edit asks again.
    if (rec.latest.doc !== doc) return;
    if (!authors || authors.commits.length === 0) {
      blamed.delete(path);
      updateDocPanes(path, () => ({ effects: setBlame.of(null) }));
      if (asked) notify('No commit has this file yet, so its lines have no authors.');
      return;
    }
    const label = (who: GitLineAuthor) => ({ text: `${who.author}, ${ago(who.time)}`, title: about(who) });
    updateDocPanes(path, () => ({ effects: setBlame.of({ authors, label }) }));
  } catch (e) {
    if (!asked) return; // only a hint: the last answer stays
    blamed.delete(path);
    notifyError('Could not read who changed this file', e);
  }
}

/** The line the cursor is on, in the current commit, on GitHub. */
export async function openCursorLineOnGithub(): Promise<void> {
  const at = focusedView();
  const git = at ? relative(at.path) : null;
  const rec = at ? docs.get(at.path) : undefined;
  if (!at || !git || !rec) return;
  const oid = useGitStore.getState().repo === git.repo ? useGitStore.getState().status?.branch.oid : null;
  const { doc, selection } = at.view.state;
  const line = doc.lineAt(selection.main.head).number;
  await openLineOnGithub(git.repo, oid ?? 'HEAD', git.rel, line);
}

async function author(): Promise<void> {
  const at = focusedView();
  if (!at || !at.view.hasFocus) return;
  const { path, view } = at;
  const rec = docs.get(path);
  const git = relative(path);
  if (!rec || !git || rec.config.large || usePreviewStore.getState().inline[path]) return;
  const { state } = view;
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  // Changed and not staged, empty, or in a conflict: there is no one to name.
  if (!line.text.trim() || !bases.get(path)?.text || hasConflicts(state) || isChangedLine(state, head)) return;
  if (known?.path !== path || known.doc !== state.doc || known.seen !== gitState) known = { path, doc: state.doc, seen: gitState, lines: new Map() };
  const { lines } = known;
  let who = lines.get(line.number);
  if (who === undefined) {
    const text = state.doc.eq(rec.saved) ? null : state.doc.toString();
    who = await gitService.blameLine(git.repo, git.rel, line.number, text);
    lines.set(line.number, who);
  }
  const now = view.state;
  if (!who || shown.get(useEditorStore.getState().focused) !== path || now.doc !== state.doc || now.doc.lineAt(now.selection.main.head).number !== line.number) return;
  const found = who;
  const note: LineNote = {
    line: line.number,
    text: `${who.author}, ${ago(who.time)} · ${who.summary}`,
    title: about(found),
    onClick: () => showCommit(git.repo, found),
    onMenu: (x, y) => commitMenu(x, y, git, found),
  };
  view.dispatch({ effects: setLineNote.of(note) });
}

// ---- wiring ---------------------------------------------------------------------------------------

/** Every file in front, after Git's state or the front tabs changed. */
function refreshShown(wait: number): void {
  for (const p of useEditorStore.getState().panes) {
    if (!p.active || !docs.has(p.active)) continue;
    schedule(p.active, wait);
    scheduleBlame(p.active, wait);
  }
}

export function startGitMarks(): () => void {
  setMarkActions({
    author: (view, who, at) => {
      const pane = [...views].find(([, v]) => v === view)?.[0];
      const file = pane === undefined ? undefined : shown.get(pane);
      const git = file ? relative(file) : null;
      if (!git) return;
      if (at) commitMenu(at.x, at.y, git, who);
      else showCommit(git.repo, who);
    },
    stage: (view, chunk, changes) => {
      const at = focusedView();
      const path = [...views].find(([, v]) => v === view)?.[0];
      const file = path === undefined ? at?.path : shown.get(path);
      const git = file ? relative(file) : null;
      const rec = file ? docs.get(file) : undefined;
      if (!file || !git || !rec) return;
      const block = blockOf(chunk, changes.base, view.state.doc);
      void (async () => {
        // Git stages what is on disk.
        if (!rec.latest.doc.eq(rec.saved) && !(await saveDoc(file))) return;
        const done = await applyBlock({ repo: git.repo, path: git.rel, origPath: null, staged: false, conflicted: false }, block);
        if (done) notify('Staged the change');
      })();
    },
  });
  const stops = [
    onDocEvent((e) => {
      if (e.type === 'closed') {
        clearTimeout(timers.get(e.path));
        timers.delete(e.path);
        bases.delete(e.path);
        marked.delete(e.path);
        blamed.delete(e.path);
        clearTimeout(blameTimers.get(e.path));
        blameTimers.delete(e.path);
        if (known?.path === e.path) known = null;
      } else if (e.type === 'edited' || e.type === 'replaced') {
        schedule(e.path, EDIT_PAUSE_MS);
        scheduleBlame(e.path, BLAME_PAUSE_MS);
      }
    }),
    useGitStore.subscribe((s, prev) => {
      if (s.status === prev.status && s.repos === prev.repos) return;
      gitState++;
      refreshShown(50);
    }),
    useEditorStore.subscribe((s, prev) => {
      if (s.panes !== prev.panes) refreshShown(30);
      if (s.cursor !== prev.cursor || s.panes !== prev.panes || s.focused !== prev.focused) scheduleAuthor();
    }),
    useSettingsStore.subscribe((s, prev) => {
      if (s.lineAuthor === prev.lineAuthor) return;
      if (s.lineAuthor) scheduleAuthor();
      else for (const v of views.values()) v.dispatch({ effects: setLineNote.of(null) });
    }),
    // Another project: nothing of the last one stays.
    useGitStore.subscribe((s) => {
      if (s.repos.length === 0 && bases.size > 0) for (const p of [...bases.keys()]) if (!s.repos.some((r) => isWithin(p, r.root))) bases.delete(p);
    }),
  ];
  refreshShown(30);
  return () => {
    for (const stop of stops) stop();
    clearTimeout(authorTimer);
    for (const t of [...timers.values(), ...blameTimers.values()]) clearTimeout(t);
    timers.clear();
    blameTimers.clear();
  };
}
