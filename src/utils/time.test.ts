import { formatRelativeTime } from './time';

describe('formatRelativeTime', () => {
  it('formats durations', () => {
    expect(formatRelativeTime(0, 30_000)).toBe('just now');
    expect(formatRelativeTime(0, 5 * 60_000)).toBe('5m ago');
    expect(formatRelativeTime(0, 2 * 3_600_000)).toBe('2h ago');
    expect(formatRelativeTime(0, 3 * 86_400_000)).toBe('3d ago');
  });
  it('never returns negative times', () => {
    expect(formatRelativeTime(10_000, 0)).toBe('just now');
  });
});
