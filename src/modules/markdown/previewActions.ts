import { create } from 'zustand';
import { useLayoutStore } from '../../stores/layout';
import { activePath, useEditorStore } from '../editor/editorStore';

/** Markdown files by name (the preview renders the focused editor's Markdown document). */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdown|mkd|mdx)$/i.test(path);
}

/** Markdown files shown as their rendered preview in place of the source (VS Code: Open Preview). */
export const usePreviewStore = create<{ inline: Record<string, true>; outline: boolean }>()(() => ({ inline: {}, outline: false }));

/** How far the in-place preview of a file was scrolled when its tab was left. */
export const previewScroll = new Map<string, number>();

/** The headings beside the preview; the same for every preview while the app is open. */
export function toggleOutline(): void {
  usePreviewStore.setState((s) => ({ outline: !s.outline }));
}

export function isInlinePreview(path: string): boolean {
  return usePreviewStore.getState().inline[path] === true;
}

/** Shows the rendered Markdown in the editor, in place of its source. */
export function showPreview(path: string | null = activePath()): void {
  if (!path) return;
  usePreviewStore.setState((s) => ({ inline: { ...s.inline, [path]: true } }));
}

/** Shows the Markdown source in the editor (the preview goes away). */
export function showSource(path: string | null = activePath()): void {
  if (!path || !usePreviewStore.getState().inline[path]) return;
  usePreviewStore.setState((s) => {
    const inline = { ...s.inline };
    delete inline[path];
    return { inline };
  });
}

/** Switches the editor between the Markdown source and its rendered preview. */
export function togglePreview(path: string | null = activePath()): void {
  if (!path) return;
  usePreviewStore.setState((s) => {
    const inline = { ...s.inline };
    if (inline[path]) delete inline[path];
    else inline[path] = true;
    return { inline };
  });
}

/** ⇧⌘V: preview in place for a Markdown file; otherwise the side panel, as before. */
export function previewShortcut(): void {
  const path = activePath();
  const meta = path ? useEditorStore.getState().meta[path] : undefined;
  if (path && meta?.languageId === 'markdown') togglePreview(path);
  else useLayoutStore.getState().toggleRight('preview');
}

/** The side panel preview (VS Code: Open Preview to the Side). */
export function togglePreviewToSide(): void {
  useLayoutStore.getState().toggleRight('preview');
}
