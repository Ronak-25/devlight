import { describe, expect, it } from 'vitest';
import { fileIconKey, folderKind } from './fileIcon';

describe('fileIconKey', () => {
  it('uses open and closed folders', () => {
    expect(fileIconKey('src', 'dir', false)).toBe('folder');
    expect(fileIconKey('src', 'dir', true)).toBe('folder-open');
  });

  it('maps extensions case-insensitively', () => {
    expect(fileIconKey('App.TSX', 'file', false)).toBe('react');
    expect(fileIconKey('util.py', 'file', false)).toBe('python');
    expect(fileIconKey('Program.cs', 'file', false)).toBe('csharp');
    expect(fileIconKey('styles.scss', 'file', false)).toBe('style');
  });

  it('recognises well-known file names before extensions', () => {
    expect(fileIconKey('package-lock.json', 'file', false)).toBe('lock');
    expect(fileIconKey('Dockerfile', 'file', false)).toBe('docker');
    expect(fileIconKey('.gitignore', 'file', false)).toBe('git');
    expect(fileIconKey('.env.local', 'file', false)).toBe('env');
  });

  it('falls back to a plain file', () => {
    expect(fileIconKey('README', 'file', false)).toBe('file');
    expect(fileIconKey('.hidden', 'file', false)).toBe('file');
    expect(fileIconKey('archive.xyz', 'file', false)).toBe('file');
  });

  it('gives tooling, tests and media their own icons', () => {
    expect(fileIconKey('package.json', 'file', false)).toBe('npm');
    expect(fileIconKey('tsconfig.node.json', 'file', false)).toBe('ts-config');
    expect(fileIconKey('vite.config.ts', 'file', false)).toBe('config');
    expect(fileIconKey('app.test.ts', 'file', false)).toBe('test');
    expect(fileIconKey('Button.spec.tsx', 'file', false)).toBe('test');
    expect(fileIconKey('README.md', 'file', false)).toBe('readme');
    expect(fileIconKey('types.d.ts', 'file', false)).toBe('ts');
    expect(fileIconKey('data.csv', 'file', false)).toBe('table');
    expect(fileIconKey('ci.yml', 'file', false)).toBe('yaml');
    expect(fileIconKey('logo.svg', 'file', false)).toBe('svg');
    expect(fileIconKey('main.cpp', 'file', false)).toBe('cpp');
    expect(fileIconKey('site.css', 'file', false)).toBe('css');
  });
});

describe('folderKind', () => {
  it('recognises common folders, case-insensitively', () => {
    expect(folderKind('src')).toBe('src');
    expect(folderKind('Components')).toBe('components');
    expect(folderKind('e2e')).toBe('test');
    expect(folderKind('.github')).toBe('github');
    expect(folderKind('node_modules')).toBe('node_modules');
  });

  it('leaves ordinary folders plain', () => {
    expect(folderKind('adr')).toBeUndefined();
    expect(folderKind('perf')).toBeUndefined();
  });
});
