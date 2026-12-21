import { computeRange, scrollToReveal } from './virtualRange';

describe('computeRange', () => {
  it('returns visible rows plus overscan', () => {
    expect(computeRange(0, 100, 20, 1000, 5)).toEqual([0, 11]);
    expect(computeRange(200, 100, 20, 1000, 5)).toEqual([5, 21]);
  });
  it('clamps to the item count', () => {
    expect(computeRange(19_000, 1000, 20, 1000, 5)).toEqual([945, 1000]);
    expect(computeRange(0, 100, 20, 0, 5)).toEqual([0, 0]);
  });
  it('renders a bounded number of rows for huge lists', () => {
    const [s, e] = computeRange(1_000_000, 800, 22, 100_000, 8);
    expect(e - s).toBeLessThan(60);
  });
});

describe('scrollToReveal', () => {
  it('scrolls up or down only when needed', () => {
    expect(scrollToReveal(0, 100, 100, 20)).toBe(0);
    expect(scrollToReveal(10, 0, 100, 20)).toBe(120);
    expect(scrollToReveal(2, 0, 100, 20)).toBeNull();
  });
});
