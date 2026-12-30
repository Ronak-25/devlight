import { useEffect, useMemo, useState } from 'react';
import { docText, openFile } from '../editor/editorApi';
import { onDocChange, onDocEvent } from '../editor/registry';
import { parseCsv } from './csv';
import { DataTable } from './DataTable';

/** A CSV file as a table, following what is typed in its text. */
export default function CsvView({ path, tools }: { path: string; tools: HTMLElement | null }) {
  const [text, setText] = useState(() => docText(path) ?? '');
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (p: string): void => {
      if (p !== path) return;
      clearTimeout(timer);
      timer = setTimeout(() => setText(docText(path) ?? ''), 300);
    };
    const stops = [onDocChange(read), onDocEvent((e) => e.type === 'replaced' && read(e.path))];
    return () => {
      clearTimeout(timer);
      stops.forEach((stop) => stop());
    };
  }, [path]);
  const csv = useMemo(() => parseCsv(text), [text]);
  if (csv.head.length === 0) return <p className="pad muted csv__empty">This file has no rows.</p>;
  return <DataTable id={path} data={csv} tools={tools} onLine={(line) => void openFile(path, { line })} />;
}
