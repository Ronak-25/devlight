import { useEditorStore } from './editorStore';
import { EditorPane } from './EditorPane';

export function EditorArea() {
  const paneCount = useEditorStore((s) => s.panes.length);
  return (
    <div className="editor-area">
      <EditorPane pane={0} />
      {paneCount > 1 ? <EditorPane pane={1} /> : null}
    </div>
  );
}
