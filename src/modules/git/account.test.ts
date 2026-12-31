import { beforeEach, describe, expect, it } from 'vitest';
import { useNotifyStore } from '../../stores/notify';
import { commitUrl, lineUrl, offerAccount, useAccount } from './account';

const on = (github: string | null) => useAccount.setState({ repo: '/r', now: { github, login: null, name: null, email: null, ownIdentity: false } });

describe('account', () => {
  beforeEach(() => useNotifyStore.setState({ current: null }));

  it('offers another account only when GitHub refused this one', () => {
    on('a/b');
    expect(offerAccount('remote: Permission to a/b.git denied to ann.\nfatal: unable to access: The requested URL returned error: 403')).toBe(true);
    expect(offerAccount('remote: Repository not found.')).toBe(true);
    expect(offerAccount('! [rejected] main -> main (fetch first)')).toBe(false);
    on(null);
    expect(offerAccount('remote: Repository not found.')).toBe(false);
  });

  it('makes addresses of commits and lines', () => {
    expect(commitUrl('a/b', 'abc')).toBe('https://github.com/a/b/commit/abc');
    expect(lineUrl('a/b', 'abc', 'src/my file#1.ts', 7)).toBe('https://github.com/a/b/blob/abc/src/my%20file%231.ts#L7');
  });
});
