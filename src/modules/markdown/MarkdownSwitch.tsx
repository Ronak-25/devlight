import { isCsvPath, showPreview, showSource, usePreviewStore } from './previewActions';

interface Props {
  preview: boolean;
  onPreview: () => void;
  onSource: () => void;
  previewTitle: string;
  sourceTitle: string;
  /** For a CSV file: Table | Text. */
  table?: boolean;
}

/** Preview | Source, as one segmented switch. */
export function PreviewSwitch({ preview, onPreview, onSource, previewTitle, sourceTitle, table = false }: Props) {
  return (
    <div className="md-switch" role="group" aria-label={table ? 'Table view' : 'Markdown view'}>
      <button
        type="button"
        className={`md-switch__seg md-switch__preview ${preview ? 'is-on' : ''}`}
        title={previewTitle}
        aria-pressed={preview}
        onClick={onPreview}
      >
        {table ? 'Table' : 'Preview'}
      </button>
      <button
        type="button"
        className={`md-switch__seg md-switch__source ${preview ? '' : 'is-on'}`}
        title={sourceTitle}
        aria-pressed={!preview}
        onClick={onSource}
      >
        {table ? 'Text' : 'Source'}
      </button>
    </div>
  );
}

/** Preview (the default for Markdown) or the source, in the same place. ⇧⌘V switches. */
export function MarkdownSwitch({ path }: { path: string }) {
  const preview = usePreviewStore((s) => s.inline[path] === true);
  const table = isCsvPath(path);
  return (
    <PreviewSwitch
      preview={preview}
      onPreview={() => showPreview(path)}
      onSource={() => showSource(path)}
      previewTitle={table ? 'Table (⇧⌘V)' : 'Preview (⇧⌘V)'}
      sourceTitle={table ? 'The file’s text (⇧⌘V)' : 'Markdown source (⇧⌘V)'}
      table={table}
    />
  );
}
