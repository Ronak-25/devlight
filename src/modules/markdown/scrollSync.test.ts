import { previewOffset } from './scrollSync';

describe('previewOffset', () => {
  const markers = [
    { line: 0, top: 0 },
    { line: 10, top: 200 },
    { line: 20, top: 260 },
  ];
  it('maps marker lines exactly', () => {
    expect(previewOffset(markers, 0, 1000, 40)).toBe(0);
    expect(previewOffset(markers, 10, 1000, 40)).toBe(200);
    expect(previewOffset(markers, 20, 1000, 40)).toBe(260);
  });
  it('interpolates between markers', () => {
    expect(previewOffset(markers, 5, 1000, 40)).toBe(100);
    expect(previewOffset(markers, 15, 1000, 40)).toBe(230);
  });
  it('interpolates to the end after the last marker', () => {
    expect(previewOffset(markers, 30, 1000, 40)).toBe(630);
  });
  it('handles a first marker after line 0 and no markers', () => {
    expect(previewOffset([{ line: 4, top: 80 }], 2, 500, 10)).toBe(40);
    expect(previewOffset([], 5, 500, 10)).toBe(0);
  });
});
