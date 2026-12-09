import { describe, expect, it } from 'vitest';
import {
  WorktreeGitError,
  branchMergeStatus,
  isDirty,
  pickableWorktreeEntries,
  removeWorktree,
  resolveNamedWorktreeEntry,
  type GitRunner,
} from './worktree_info.ts';

describe('pickableWorktreeEntries', () => {
  const entries = [
    { path: '/repo', branch: 'main', locked: false, bare: false },
    { path: '/codex/a/noemata', branch: null, locked: false, bare: false },
    { path: '/codex/b/noemata', branch: null, locked: false, bare: false },
    { path: '/manual/feature', branch: 'feature', locked: false, bare: false },
    { path: '/repo/.claude/worktrees/active', branch: 'claude/active', locked: true, bare: false },
  ];
  const names = new Map([
    ['/repo', null],
    ['/codex/a/noemata', 'noemata'],
    ['/codex/b/noemata', 'noemata1'],
    ['/manual/feature', 'feature'],
    ['/repo/.claude/worktrees/active', 'active'],
  ]);
  const roots = [
    { path: '/codex', worktreeDepth: 2 },
    { path: '/repo/.claude/worktrees', worktreeDepth: 1 },
  ];

  it('keeps agent worktrees with identical checkout basenames distinct', () => {
    expect(
      pickableWorktreeEntries(entries, null, (path) => names.get(path) ?? null, roots),
    ).toEqual([
      { ...entries[1], name: 'noemata' },
      { ...entries[2], name: 'noemata1' },
    ]);
  });

  it('excludes the current worktree', () => {
    expect(
      pickableWorktreeEntries(entries, 'noemata', (path) => names.get(path) ?? null, roots).map(
        (entry) => entry.name,
      ),
    ).toEqual(['noemata1']);
  });
});

describe('resolveNamedWorktreeEntry', () => {
  const entries = [
    { path: '/codex/a/noemata', branch: null, locked: false, bare: false },
    { path: '/codex/b/noemata', branch: null, locked: false, bare: false },
  ];
  const names = new Map([
    ['/codex/a/noemata', 'noemata'],
    ['/codex/b/noemata', 'noemata1'],
  ]);
  const resolveName = (path: string): string | null => names.get(path) ?? null;

  it('preserves the Git name when a basename alias identifies one worktree', () => {
    expect(resolveNamedWorktreeEntry('noemata', [entries[1]], resolveName)).toEqual({
      ...entries[1],
      name: 'noemata1',
    });
  });

  it('prefers an exact Git name over a shared checkout basename', () => {
    expect(resolveNamedWorktreeEntry('noemata', entries, resolveName)).toEqual({
      ...entries[0],
      name: 'noemata',
    });
  });

  it('rejects an ambiguous basename alias', () => {
    const ambiguousNames = new Map([
      ['/codex/a/noemata', 'repo2'],
      ['/codex/b/noemata', 'repo3'],
    ]);
    expect(
      resolveNamedWorktreeEntry('noemata', entries, (path) => ambiguousNames.get(path) ?? null),
    ).toBeNull();
  });
});

/** A git runner that replays canned answers and records the commands it saw. */
function fakeGit(answers: Record<string, string | null>): {
  run: GitRunner;
  calls: string[][];
} {
  const calls: string[][] = [];
  const run: GitRunner = async (args) => {
    calls.push(args);
    const key = args.join(' ');
    return key in answers ? answers[key] : null;
  };
  return { run, calls };
}

describe('branchMergeStatus', () => {
  it('reports merged when the branch is not ahead of main', async () => {
    const { run } = fakeGit({ 'rev-list --count main..feature': '0' });
    expect(await branchMergeStatus('main', 'feature', run)).toEqual({ state: 'merged', ahead: 0 });
  });

  it('reports merged when a squash-equivalent patch is already in main', async () => {
    const { run, calls } = fakeGit({
      'rev-list --count main..feature': '2',
      'merge-base main feature': 'base',
      'rev-parse feature^{tree}': 'tree',
      'commit-tree tree -p base -m squash-probe': 'dangling',
      'cherry main dangling': '- dangling',
    });
    expect(await branchMergeStatus('main', 'feature', run)).toEqual({ state: 'merged', ahead: 2 });
    expect(calls.at(-1)).toEqual(['cherry', 'main', 'dangling']);
  });

  it('reports unmerged when the squash probe is absent from main', async () => {
    const { run } = fakeGit({
      'rev-list --count main..feature': '3',
      'merge-base main feature': 'base',
      'rev-parse feature^{tree}': 'tree',
      'commit-tree tree -p base -m squash-probe': 'dangling',
      'cherry main dangling': '+ dangling',
    });
    expect(await branchMergeStatus('main', 'feature', run)).toEqual({
      state: 'unmerged',
      ahead: 3,
    });
  });

  it('reports unknown when a git command fails', async () => {
    const { run } = fakeGit({ 'rev-list --count main..feature': null });
    expect(await branchMergeStatus('main', 'feature', run)).toEqual({ state: 'unknown', ahead: 0 });

    const partial = fakeGit({
      'rev-list --count main..feature': '1',
      'merge-base main feature': null,
      'rev-parse feature^{tree}': 'tree',
    });
    expect(await branchMergeStatus('main', 'feature', partial.run)).toEqual({
      state: 'unknown',
      ahead: 1,
    });
  });
});

describe('isDirty', () => {
  it('is true when status --porcelain has output', async () => {
    const { run, calls } = fakeGit({ '-C /wt status --porcelain': ' M file.ts' });
    expect(await isDirty('/wt', run)).toBe(true);
    expect(calls[0]).toEqual(['-C', '/wt', 'status', '--porcelain']);
  });

  it('is false for a clean tree and on failure', async () => {
    expect(await isDirty('/wt', fakeGit({ '-C /wt status --porcelain': '' }).run)).toBe(false);
    expect(await isDirty('/wt', fakeGit({}).run)).toBe(false);
  });
});

describe('removeWorktree', () => {
  it('force-removes the worktree directory', async () => {
    const { run, calls } = fakeGit({ 'worktree remove --force --force /wt/foo': '' });
    await removeWorktree('/wt/foo', run);
    expect(calls[0]).toEqual(['worktree', 'remove', '--force', '--force', '/wt/foo']);
  });

  it('throws WorktreeGitError on failure', async () => {
    await expect(removeWorktree('/wt/foo', fakeGit({}).run)).rejects.toSatisfy(WorktreeGitError.is);
  });
});
