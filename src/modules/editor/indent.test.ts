import { DEFAULT_INDENT, detectIndent } from './indent';

describe('detectIndent', () => {
  it('detects tabs', () => {
    expect(detectIndent('a {\n\tb;\n\tc {\n\t\td;\n\t}\n}').unit).toBe('\t');
  });
  it('detects 2 spaces', () => {
    expect(detectIndent('a:\n  b:\n    c: 1\n  d: 2\n').unit).toBe('  ');
  });
  it('detects 4 spaces', () => {
    expect(detectIndent('def f():\n    if x:\n        return 1\n    return 2\n').unit).toBe('    ');
  });
  it('defaults for unindented text', () => {
    expect(detectIndent('a\nb\nc')).toEqual(DEFAULT_INDENT);
  });
});
