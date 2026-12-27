import type { GitLogCommit } from '../../types/ipc';

/** The commits on `head` that `base` does not have, newest first. Merges are left out. */
export function newCommits(log: readonly GitLogCommit[], head: string | null, base: string): GitLogCommit[] {
  const byHash = new Map(log.map((c) => [c.hash, c]));
  const reach = (from: readonly string[], not?: ReadonlySet<string>): Set<string> => {
    const seen = new Set<string>();
    const todo = [...from];
    for (let h = todo.pop(); h !== undefined; h = todo.pop()) {
      if (seen.has(h) || not?.has(h)) continue;
      seen.add(h);
      todo.push(...(byHash.get(h)?.parents ?? []));
    }
    return seen;
  };
  const isBase = (ref: string): boolean => {
    const name = ref.replace(/^HEAD -> /, '');
    return name === `refs/heads/${base}` || (name.startsWith('refs/remotes/') && name.split('/').slice(3).join('/') === base);
  };
  const starts = log.filter((c) => c.refs.some(isBase)).map((c) => c.hash);
  // The base is not among the commits read: no way to tell which are new.
  if (!head || starts.length === 0) return [];
  const old = reach(starts);
  const mine = reach([head], old);
  return log.filter((c) => mine.has(c.hash) && c.parents.length < 2);
}

/** What a pull request says before the user edits it. */
export function draftText(commits: readonly GitLogCommit[], branch: string): { title: string; body: string } {
  if (commits.length === 1) return { title: commits[0]!.subject, body: '' };
  const words = branch.split('/').pop()!.replace(/[-_]+/g, ' ').trim();
  return {
    title: words ? words[0]!.toUpperCase() + words.slice(1) : branch,
    body: [...commits].reverse().map((c) => `- ${c.subject}`).join('\n'),
  };
}
