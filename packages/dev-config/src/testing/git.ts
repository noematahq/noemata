import { spawnSync } from 'node:child_process';
import { GitCommandError } from './git_errors.ts';

/**
 * Builds the environment for a test git command without inherited `GIT_*`
 * variables or system and global config files, and with a fixed commit identity.
 */
function testEnvironment(): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
}

/**
 * Runs git in `cwd` for a test and returns its trimmed stdout. Use it for every
 * git command a test runs against a repository the test created.
 *
 * The command runs in `cwd` without inherited `GIT_*` variables or system and
 * global config files. Git hooks in linked worktrees inherit `GIT_DIR`, which
 * overrides `cwd` and `-C`; an unfiltered `git init` can reinitialize the
 * repository running the hook. The command also uses a fixed commit identity.
 *
 * @throws {GitCommandError} when git exits with a non-zero code.
 */
export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, {
    cwd,
    env: testEnvironment(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error !== undefined) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new GitCommandError(args, result.status, result.stderr);
  }
  return result.stdout.trim();
}
