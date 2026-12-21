import type { ResourceEntry, ResourceReport } from '../../types/ipc';

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(0, Math.round(n / 1024))} KB`;
  const mb = n / (1024 * 1024);
  return mb < 1024 ? `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB` : `${(mb / 1024).toFixed(2)} GB`;
}

export function formatCpu(p: number | null): string {
  return p === null ? '…' : `${p.toFixed(1)}%`;
}

/** Names from the UI (terminal titles, connection names) replace the backend's generic labels. */
export function withLabels(
  entries: ResourceEntry[],
  names: { terminals: Map<number, string>; databases: Map<number, string> },
): ResourceEntry[] {
  return entries.map((e) => {
    if (e.id === null) return e;
    if (e.kind === 'terminal') {
      const t = names.terminals.get(e.id);
      return t ? { ...e, label: t } : e;
    }
    if (e.kind === 'database') {
      const d = names.databases.get(e.id);
      return d ? { ...e, label: d } : e;
    }
    return e;
  });
}

/** Entries the "stop idle" buttons would act on. */
export function idleOf(report: ResourceReport | null, kind: 'terminal' | 'languageServer'): ResourceEntry[] {
  return report?.entries.filter((e) => e.kind === kind && e.idle && e.id !== null) ?? [];
}

/** What the window holds: documents and editor views (frontend memory lives in WebContent). */
export interface WindowStats {
  documents: number;
  editorViews: number;
  textChars: number;
}
