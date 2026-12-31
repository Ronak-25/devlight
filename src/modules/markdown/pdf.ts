import './markdown.scss';
import { markdownService } from '../../services/markdown';
import { toolsService } from '../../services/tools';
import { showZoom, useSettingsStore } from '../settings/settingsStore';
import { notify, notifyError } from '../../stores/notify';
import { baseName } from '../../utils/path';
import { docText } from '../editor/editorApi';
import { highlightCodeBlocks } from './codeHighlight';
import { drawLight } from './diagrams';
import { langName, replaceMedia } from './pageTools';
import { loadImages, wantsImages } from './webImages';

let busy = false;

/** The whole document as it prints: light colours, no buttons, every diagram and code block done. */
export async function printPage(path: string, text: string): Promise<HTMLElement> {
  const { html } = await markdownService.render(text, path);
  const page = document.createElement('template');
  page.innerHTML = html;
  replaceMedia(page.content);
  const holder = document.createElement('div');
  holder.className = 'print-page';
  holder.dataset['theme'] = 'light';
  const body = document.createElement('div');
  body.className = 'md-preview';
  body.append(page.content);
  holder.append(body);
  document.body.append(holder);
  try {
    if (wantsImages(path)) await loadImages(body, () => true);
    await highlightCodeBlocks(body, () => true);
    for (const code of [...body.querySelectorAll<HTMLElement>('pre > code.language-mermaid')]) {
      const svg = await drawLight(code.textContent ?? '', holder).catch(() => null);
      if (!svg) continue; // its source prints instead
      const figure = document.createElement('div');
      figure.className = 'print-page__diagram';
      figure.innerHTML = svg; // sanitised by Mermaid, as in the preview
      code.parentElement!.replaceWith(figure);
    }
    for (const pre of body.querySelectorAll<HTMLElement>('pre')) {
      const lang = [...(pre.querySelector(':scope > code')?.classList ?? [])].find((c) => c.startsWith('language-'));
      if (lang) pre.dataset['lang'] = langName(lang.slice('language-'.length));
    }
    await Promise.all([...body.querySelectorAll('img')].map((i) => i.decode?.().catch(() => undefined)));
    return holder;
  } catch (e) {
    holder.remove();
    throw e;
  }
}

/** Asks where, and saves the document there as a PDF. Unsaved text is in it too. */
export async function exportPdf(path: string): Promise<void> {
  const text = docText(path);
  if (busy || text === null) return;
  busy = true;
  let page: HTMLElement | null = null;
  try {
    const target = await toolsService.choosePdf(`${baseName(path).replace(/\.[^.]+$/, '')}.pdf`);
    if (!target) return;
    notify('Making the PDF…');
    page = await printPage(path, text);
    // Paper has its own size.
    await showZoom(100);
    await toolsService.writePdf();
    notify(`Saved ${baseName(target)}`);
  } catch (e) {
    notifyError('Could not make the PDF', e);
  } finally {
    page?.remove();
    void showZoom(useSettingsStore.getState().zoom);
    busy = false;
  }
}
