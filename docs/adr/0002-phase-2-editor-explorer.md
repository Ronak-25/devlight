# ADR 0002 — Editor and explorer design (Phase 2)

**Status:** accepted (2026-12-13)

1. **Document text never enters React.** CodeMirror `EditorState`s live in a plain registry (`modules/editor/registry.ts`). React only sees per-document metadata (name, dirty, conflict, line ending) and a throttled (50 ms) cursor position. Dirty state is computed 100 ms after an edit by comparing against the saved `Text`, so undoing back to the saved text clears it.
2. **One `EditorView` per pane, reused.** Switching tabs swaps the view's state with `setState` and restores a scroll snapshot. Up to two panes. The same file in both panes keeps two states kept in sync with mirrored change sets. Mirrored changes are marked so they're not re-mirrored and stay out of the other pane's undo history.
3. **Closing a document's last tab disposes everything** (states, history, timers, metadata). Tested.
4. **Saves are atomic** (temp file + fsync + rename, permissions copied). They carry the mtime the editor last saw, and the backend refuses with `Conflict` if the file changed in the meantime. Trade-off: rename replaces the inode, so hard links and extended attributes on the saved file are not preserved.
5. **External changes:** the watcher event triggers a `stat`. Clean documents reload silently. Dirty ones show a banner (Reload / Overwrite). Deleted files show Save to Recreate / Close.
6. **Explorer lists one directory at a time, on expand.** It never walks the tree. Watcher events re-list only directories that are already loaded. Rows are virtualized (fixed 22 px height, about 40 DOM rows).
7. **Built-in excludes** (`.git`, `node_modules`, `dist`, `build`, `coverage`, `target`, virtualenvs, caches…) apply to the explorer, the watcher, quick-open and search. Quick-open and search also honour `.gitignore`, even outside git repos. Per-project configuration is planned for workspace settings.
8. **Quick-open index** is built on first ⌘P. It is rebuilt only when the watcher reports a file being added or removed, not when content is edited. It's capped at 300k files.
9. **Delete = move to the OS Trash**, never permanent deletion.
10. **Native menu (macOS) replaces Tauri's default.** The default binds ⌘W to "Close Window" and ⌘Z to WebView undo. Quit and window-close go through the frontend so unsaved changes get a Save / Don't Save / Cancel prompt.
11. **Files read as UTF-8 only** (BOM preserved). Other encodings are refused with a clear message. Binary files (NUL in the first 8 KB) are refused. Over 20 MB opens read-only. Over 100 MB is refused. Over 2 MB disables selection-match highlighting.
12. **`devlite <folder>` opens a folder at startup.** Launching the app with a folder is an explicit user choice, the same as the picker.
13. **Shortcuts match on physical key codes as well as `key`**, because macOS Option changes `event.key` (⌥Z → "Ω").
