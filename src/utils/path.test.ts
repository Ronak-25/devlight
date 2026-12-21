import { baseName, isWithin, parentPath, relativeTo, resolveRelative, stemLength } from './path';

describe('path utils', () => {
  it('baseName / parentPath', () => {
    expect(baseName('/a/b/c.ts')).toBe('c.ts');
    expect(parentPath('/a/b/c.ts')).toBe('/a/b');
    expect(parentPath('/a')).toBe('/');
    expect(baseName('C:\\x\\y.rs')).toBe('y.rs');
    expect(parentPath('C:\\x\\y.rs')).toBe('C:\\x');
    expect(parentPath('C:\\x')).toBe('C:\\');
  });

  it('isWithin respects component boundaries', () => {
    expect(isWithin('/ws/src/a.ts', '/ws')).toBe(true);
    expect(isWithin('/ws', '/ws')).toBe(true);
    expect(isWithin('/ws-evil/a.ts', '/ws')).toBe(false);
  });

  it('relativeTo', () => {
    expect(relativeTo('/ws/src/a.ts', '/ws')).toBe('src/a.ts');
    expect(relativeTo('/ws', '/ws')).toBe('');
  });

  it('stemLength', () => {
    expect(stemLength('main.rs')).toBe(4);
    expect(stemLength('.env')).toBe(4);
    expect(stemLength('Makefile')).toBe(8);
  });
});

describe('resolveRelative', () => {
  it('joins and normalises', () => {
    expect(resolveRelative('/ws/docs', 'a.md')).toBe('/ws/docs/a.md');
    expect(resolveRelative('/ws/docs', './sub/b.md')).toBe('/ws/docs/sub/b.md');
    expect(resolveRelative('/ws/docs', '../README.md')).toBe('/ws/README.md');
    expect(resolveRelative('/ws', '../../..')).toBeNull();
    expect(resolveRelative('C:\\ws\\docs', '..\\a.md')).toBe('C:\\ws\\a.md');
  });
});
