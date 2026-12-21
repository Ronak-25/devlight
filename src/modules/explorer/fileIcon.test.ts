import { describe, expect, it } from 'vitest';
import { fileIconKey } from './fileIcon';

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
});
