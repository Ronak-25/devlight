import { describe, expect, it } from 'vitest';
import type { ResourceEntry, ResourceReport } from '../../types/ipc';
import { formatBytes, formatCpu, idleOf, withLabels } from './resourceModel';

const e = (over: Partial<ResourceEntry>): ResourceEntry => ({
  kind: 'terminal',
  id: 1,
  label: 'Terminal 1',
  detail: '',
  processes: [],
  footprintBytes: 0,
  cpuPercent: null,
  idle: false,
  ...over,
});

describe('resource model', () => {
  it('formats sizes and CPU', () => {
    expect(formatBytes(512 * 1024)).toBe('512 KB');
    expect(formatBytes(5.25 * 1024 * 1024)).toBe('5.3 MB');
    expect(formatBytes(85.6 * 1024 * 1024)).toBe('86 MB');
    expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe('1.50 GB');
    expect(formatCpu(null)).toBe('…');
    expect(formatCpu(0.04)).toBe('0.0%');
  });

  it('uses UI names and finds idle entries', () => {
    const entries = [e({}), e({ kind: 'database', id: 3, label: 'Database connection 3' }), e({ kind: 'app', id: null, label: 'DevLite' })];
    const named = withLabels(entries, { terminals: new Map([[1, 'zsh — api']]), databases: new Map([[3, 'Local PG']]) });
    expect(named.map((x) => x.label)).toEqual(['zsh — api', 'Local PG', 'DevLite']);
    const report: ResourceReport = {
      supported: true,
      webviewAttributed: true,
      entries: [e({ idle: true }), e({ id: 2, idle: false }), e({ kind: 'languageServer', id: 9, idle: true }), e({ kind: 'languageServer', id: null, idle: true })],
      totalFootprintBytes: 0,
      totalCpuPercent: null,
      sampleMs: 3,
    };
    expect(idleOf(report, 'terminal').map((x) => x.id)).toEqual([1]);
    expect(idleOf(report, 'languageServer').map((x) => x.id)).toEqual([9]);
    expect(idleOf(null, 'terminal')).toEqual([]);
  });
});
