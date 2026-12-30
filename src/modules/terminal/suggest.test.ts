import { describe, expect, it } from 'vitest';
import { MAX_SHOWN, mayKeep, parseSaid, suggest } from './suggest';

const texts = (typed: string, used: string[] = [], tasks: string[] = []): string[] => suggest(typed, used, tasks).map((s) => s.text);

describe('terminal suggestions', () => {
  it('has commands used before first, then the project, then everyday ones', () => {
    const out = suggest('npm r', ['npm run e2e', 'git push'], ['npm run storybook']);
    expect(out.slice(0, 3)).toEqual([
      { text: 'npm run e2e', note: 'Used before' },
      { text: 'npm run storybook', note: 'This project' },
      { text: 'npm run dev', note: 'Start the dev server' },
    ]);
  });

  it('suggests only what goes on from the typed text, each once', () => {
    expect(texts('git status')).toEqual([]);
    expect(texts('git sta', ['git status', 'git status -s', 'Git sta'])).toEqual(['git status', 'git status -s', 'git stash', 'git stash pop']);
    expect(texts('git switch ')).toEqual(['git switch -c ']);
    expect(texts('')).toEqual([]);
    expect(texts('   ')).toEqual([]);
  });

  it('keeps a place for the project when the history is long', () => {
    const out = texts('npm', Array.from({ length: 20 }, (_, i) => `npm run a${i}`), ['npm run preview']);
    expect(out).toHaveLength(MAX_SHOWN);
    expect(out).toContain('npm run preview');
  });

  it('does not keep secrets, or what began with a space', () => {
    expect(['git push', 'export TOKEN=1', ' ls -la', 'curl https://me:pw@x.y', 'mysql --password=x'].map(mayKeep)).toEqual([true, false, false, false, false]);
  });

  it('listens only to its own shell', () => {
    expect(parseSaid('abc;e;echo a;b', 'abc')).toEqual({ done: false, text: 'echo a;b' });
    expect(parseSaid('abc;d;', 'abc')).toEqual({ done: true, text: '' });
    expect(parseSaid('xyz;e;rm -rf /', 'abc')).toBeNull();
    expect(parseSaid('abc;x;ls', 'abc')).toBeNull();
  });
});
