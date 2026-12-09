import { git } from '@noemata/dev-config/testing/git.ts';
import { GitCommandError } from '@noemata/dev-config/testing/git_errors.ts';

/**
 * Whether git itself considers `relPath` ignored under `cwd` (a real git repo).
 * Asserting through `git check-ignore` rather than against the generated text is
 * the point: pattern semantics (anchoring, re-includes, escaping) are git's, and
 * only git can confirm we got them right.
 */
export function isIgnored(cwd: string, relPath: string): boolean {
  try {
    git(cwd, 'check-ignore', '-q', '--', relPath);
    return true; // exit 0 → ignored
  } catch (error) {
    if (GitCommandError.is(error) && error.exitCode === 1) {
      return false; // exit 1 → not ignored
    }
    throw error;
  }
}
