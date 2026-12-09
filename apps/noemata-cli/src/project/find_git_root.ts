import { execFile } from 'node:child_process';
import { findAncestor } from './find_ancestor.ts';

export async function findGitRoot(startDir: string): Promise<string | null> {
  try {
    return await gitRevParseRoot(startDir);
  } catch {
    return findAncestor(startDir, '.git');
  }
}

/**
 * Run a read-only git command anchored on `cwd`, returning trimmed stdout and
 * rejecting on a non-zero exit.
 *
 * The ambient git environment (`GIT_DIR`, `GIT_WORK_TREE`, …) is stripped so the
 * command is anchored on `cwd` rather than on whatever git operation invoked this
 * process. Without that, running inside a git hook (e.g. `pre-push`) leaks
 * `GIT_DIR` into the child, which takes precedence over both `cwd` and `-C` and
 * silently retargets the command at the hook's repository.
 */
export function runGit(args: string[], cwd: string): Promise<string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, env }, (err, stdout) => {
      if (err) {
        reject(err);
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

/**
 * Resolve the work-tree root containing `cwd` via git. Rejects when git reports
 * no work tree — including the empty-output detached/bare case — so the caller
 * falls back to a filesystem walk.
 */
async function gitRevParseRoot(cwd: string): Promise<string> {
  const root = await runGit(['rev-parse', '--show-toplevel'], cwd);
  if (root === '') {
    throw new Error('git rev-parse returned no work-tree root');
  }
  return root;
}
