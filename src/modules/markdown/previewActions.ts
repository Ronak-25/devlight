import { useLayoutStore } from '../../stores/layout';

/** Markdown files by name (the preview renders the focused editor's Markdown document). */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdown|mkd|mdx)$/i.test(path);
}

/** Shows the Markdown preview beside the editor (VS Code: Open Preview to the Side). */
export function showPreview(): void {
  const layout = useLayoutStore.getState();
  if (!layout.visible.right) layout.toggle('right');
}

export function togglePreview(): void {
  useLayoutStore.getState().toggle('right');
}
