import { expect, it } from 'vitest';
import type { GitLogCommit } from '../../types/ipc';
import { draftText, newCommits } from './prDraft';

const c = (hash: string, parents: string[], refs: string[] = []): GitLogCommit => ({ hash, parents, refs, author: 'a', time: 0, subject: `s-${hash}` });
const log = [c('d', ['m', 'b'], ['HEAD -> refs/heads/feat/new-login']), c('m', ['b'], ['refs/remotes/origin/main']), c('b', ['f']), c('f', ['a']), c('a', [], ['refs/heads/main'])];

it('takes only the commits the base does not have', () => {
  const l = [c('e', ['d']), ...log];
  expect(newCommits(l, 'e', 'main').map((x) => x.hash)).toEqual(['e']);
  expect(newCommits([c('y', ['x'], ['refs/heads/x']), c('x', ['a']), c('a', [], ['refs/remotes/origin/main'])], 'y', 'main').map((x) => x.hash)).toEqual(['y', 'x']);
  expect(newCommits(l, 'e', 'develop')).toEqual([]);
  expect(newCommits(l, null, 'main')).toEqual([]);
});

it('starts the text from them', () => {
  expect(draftText([c('a', [])], 'x')).toEqual({ title: 's-a', body: '' });
  expect(draftText([c('b', []), c('a', [])], 'feat/new-login')).toEqual({ title: 'New login', body: '- s-a\n- s-b' });
});
