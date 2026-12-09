import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { git } from './git.ts';
import { GitCommandError } from './git_errors.ts';

let directory: string;

beforeEach(() => {
  // Git prints physical paths, and the OS temporary directory can be a symlink.
  directory = realpathSync(mkdtempSync(join(tmpdir(), 'testing-git-')));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

/** The parts of a repository that `git init`, `commit`, and `worktree add` write. */
function repositoryState(repository: string): Record<string, string> {
  return {
    config: readFileSync(join(repository, '.git/config'), 'utf8'),
    refs: git(repository, 'for-each-ref'),
    worktrees: git(repository, 'worktree', 'list', '--porcelain'),
  };
}

describe('git', () => {
  it('leaves the repository of an ambient GIT_DIR unchanged', () => {
    // Git exports the git dir of a linked worktree to a hook that runs there.
    const hookRepository = join(directory, 'hook-repository');
    const hookWorktree = join(directory, 'hook-worktree');
    git(directory, 'init', '--quiet', hookRepository);
    git(hookRepository, 'commit', '--quiet', '--allow-empty', '--message', 'Base');
    git(hookRepository, 'worktree', 'add', '--quiet', '--detach', hookWorktree);
    const before = repositoryState(hookRepository);
    vi.stubEnv('GIT_DIR', git(hookWorktree, 'rev-parse', '--absolute-git-dir'));

    const repository = join(directory, 'repository');
    git(directory, 'init', '--quiet', '--initial-branch=main', repository);
    git(repository, 'commit', '--quiet', '--allow-empty', '--message', 'Initial');
    git(repository, 'worktree', 'add', '--quiet', '-b', 'feature', join(directory, 'feature'));

    expect({
      hookRepository: repositoryState(hookRepository),
      gitDir: git(repository, 'rev-parse', '--absolute-git-dir'),
      branches: git(repository, 'branch', '--format=%(refname:short)').split('\n'),
    }).toEqual({
      hookRepository: before,
      gitDir: join(repository, '.git'),
      branches: ['feature', 'main'],
    });
  });

  it('commits with a fixed identity and without the global config', () => {
    writeFileSync(
      join(directory, '.gitconfig'),
      '[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n',
    );
    vi.stubEnv('HOME', directory);
    const repository = join(directory, 'repository');
    git(directory, 'init', '--quiet', repository);

    git(repository, 'commit', '--quiet', '--allow-empty', '--message', 'Initial');

    expect(git(repository, 'log', '--format=%an <%ae> %s')).toBe('Test <test@example.com> Initial');
  });

  it('throws a GitCommandError that carries the exit code', () => {
    const repository = join(directory, 'repository');
    git(directory, 'init', '--quiet', repository);
    writeFileSync(join(repository, '.gitignore'), 'ignored.txt\n');

    expect(git(repository, 'check-ignore', 'ignored.txt')).toBe('ignored.txt');
    expect(() => git(repository, 'check-ignore', 'tracked.txt')).toThrow(
      expect.objectContaining({ name: 'GitCommandError', exitCode: 1 }),
    );
    expect(() => git(repository, 'no-such-command')).toThrow(GitCommandError);
  });
});
