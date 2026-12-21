const UNITS: ReadonlyArray<readonly [ms: number, label: string]> = [
  [86_400_000, 'd'],
  [3_600_000, 'h'],
  [60_000, 'm'],
];

/** Compact "3d ago" style formatter. */
export function formatRelativeTime(thenMs: number, nowMs: number): string {
  const diff = Math.max(0, nowMs - thenMs);
  for (const [ms, label] of UNITS) {
    if (diff >= ms) return `${Math.floor(diff / ms)}${label} ago`;
  }
  return 'just now';
}
