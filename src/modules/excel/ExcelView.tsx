import './excel.scss';
import { useEffect, useState } from 'react';
import { fsService } from '../../services/fs';
import { toIpcError } from '../../services/ipc';
import type { ExcelSheet } from '../../types/ipc';
import { openFile } from '../editor/editorApi';
import { useEditorStore } from '../editor/editorStore';
import { SheetPage } from './SheetPage';

/** The sheet a workbook was left at, by its name, while DevLite is open. */
const left = new Map<string, number>();

/** An Excel workbook to look at: one sheet, the others as tabs below it. */
export default function ExcelView({ path, tools }: { path: string; tools: HTMLElement | null }) {
  const revision = useEditorStore((s) => s.meta[path]?.revision ?? 0);
  const [wanted, setWanted] = useState<number | null>(() => left.get(path) ?? null);
  const [sheet, setSheet] = useState<ExcelSheet | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fsService.readExcel(path, wanted).then(
      (found) => {
        if (!alive) return;
        if (!found) {
          // A web page or CSV text that is only called .xls.
          void openFile(path, { asText: true });
          return;
        }
        setError(null);
        setSheet(found);
      },
      (e: unknown) => alive && setError(toIpcError(e).message),
    );
    return () => {
      alive = false;
    };
  }, [path, wanted, revision]);

  if (error) {
    return (
      <div className="image-view image-view--error">
        <p>
          <strong>Cannot show this workbook.</strong>
          <span className="muted">{error}</span>
        </p>
      </div>
    );
  }
  if (!sheet) return null;
  const pick = (i: number): void => {
    left.set(path, i);
    setWanted(i);
  };
  const id = `${path}\n${sheet.names[sheet.shown]}`;
  const tabs = (
    <div className="sheet__tabs" role="tablist" aria-label="Sheets">
      {sheet.names.map((name, i) => (
        <button
          key={i}
          type="button"
          role="tab"
          aria-selected={i === sheet.shown}
          className={`sheet__tab ${i === sheet.shown ? 'is-on' : ''}`}
          title={name}
          ref={i === sheet.shown ? (el) => el?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) : undefined}
          onClick={() => pick(i)}
        >
          {name}
        </button>
      ))}
    </div>
  );
  return <SheetPage key={id} id={id} sheet={sheet} tools={tools} tabs={tabs} />;
}
