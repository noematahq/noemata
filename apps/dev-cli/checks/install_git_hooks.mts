import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Points git at the tracked `.githooks` directory so the repo's hooks
 * (currently just `pre-push`) are picked up without copying anything into
 * `.git/hooks`. Run automatically from the `prepare` lifecycle script on every
 * `pnpm install`, and re-runnable by hand via `pnpm hooks:install`.
 *
 * Kept dependency-free (node builtins only) so it works during `prepare`,
 * before workspace packages are built. A failure here must never fail the
 * install, so anything unexpected is reported and swallowed.
 */
const rootDir = path.resolve(import.meta.dirname, '../../..');
const hooksDir = '.githooks';

function isGitRepo(): boolean {
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], { cwd: rootDir, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

if (!isGitRepo()) {
  // Installed outside a git checkout (e.g. a CI tarball). Nothing to wire up.
  process.exit(0);
}

try {
  // A relative core.hooksPath resolves against each worktree's root, so this
  // single setting makes `.githooks` apply to the main tree and every worktree.
  execFileSync('git', ['config', 'core.hooksPath', hooksDir], { cwd: rootDir, stdio: 'ignore' });

  const hookPath = path.join(rootDir, hooksDir, 'pre-push');
  if (existsSync(hookPath)) {
    chmodSync(hookPath, 0o755);
  }
  process.stdout.write(`Git hooks installed (core.hooksPath=${hooksDir}).\n`);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Skipped git hook install: ${message}\n`);
}
