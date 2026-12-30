import { EditorView } from '@codemirror/view';
import { toolsService } from '../../services/tools';
import { notify, notifyError } from '../../stores/notify';
import { isMarkdownPath } from '../markdown/previewActions';
import { shown, views } from './registry';

const pathOf = (view: EditorView): string | null => {
  for (const [pane, v] of views) if (v === view) return shown.get(pane) ?? null;
  return null;
};

function base64(file: File): Promise<string> {
  return new Promise((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result).replace(/^[^,]*,/, ''));
    r.onerror = () => fail(r.error ?? new Error('The picture could not be read'));
    r.readAsDataURL(file);
  });
}

async function add(view: EditorView, path: string, files: readonly File[]): Promise<void> {
  try {
    const links: string[] = [];
    for (const f of files) links.push(`![](${await toolsService.saveImage(path, await base64(f))})`);
    if (pathOf(view) !== path) {
      notify('The picture is saved in the images folder beside the document');
      return;
    }
    view.dispatch(view.state.replaceSelection(links.join('\n')), { userEvent: 'input.paste', scrollIntoView: true });
  } catch (e) {
    notifyError('Could not paste the picture', e);
  }
}

/** A picture pasted into a Markdown file is saved beside it, and a link to it goes into the text. */
export const pasteImage = EditorView.domEventHandlers({
  paste(e, view) {
    const data = e.clipboardData;
    // Copied text often brings a picture of itself: the text is what is meant.
    if (!data || view.state.readOnly || data.types.includes('text/plain')) return false;
    const files = [...data.files].filter((f) => f.type.startsWith('image/'));
    const path = pathOf(view);
    if (files.length === 0 || !path || !isMarkdownPath(path)) return false;
    e.preventDefault();
    void add(view, path, files);
    return true;
  },
});
