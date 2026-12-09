import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { findGitRoot } from './find_git_root.ts';
import { isOutsideRoot } from './is_outside_root.ts';

/**
 * The repository containing {@link projectDir}, or the project directory itself
 * when it is not in a git tree.
 *
 * The unit of sharing for everything anchored above a single project, and so the
 * boundary `integrations.external_edits` is judged against: a write
 * under this root lands in a checkout the user already owns, reviews and can
 * revert, while a write above it reaches their machine
 * (`~/.claude/settings.json`) and survives deleting the repo.
 *
 * It is also where the agent skills install, which is where Claude Code and
 * Cursor look for them — one repo-wide set shared by every project in it. Those
 * are governed by `integrations.skills` alone, never by
 * `external_edits`: they stay inside this root by construction.
 *
 * Never returns the home directory or an ancestor of it. A tracked `$HOME` — an
 * ordinary dotfiles setup — would otherwise pull every host-level config file
 * inside the boundary, so `--no-external-edits` would stop protecting the very
 * files it exists for. There the project directory is the only honest answer.
 */
export async function resolveRepoRoot(projectDir: string): Promise<string> {
  const gitRoot = await findGitRoot(projectDir);
  if (gitRoot === null) {
    return projectDir;
  }
  const root = await inCallerSpelling(gitRoot, projectDir);
  return isOutsideRoot(root, os.homedir()) ? root : projectDir;
}

/**
 * Re-express {@link gitRoot} in {@link projectDir}'s own spelling.
 *
 * `git rev-parse --show-toplevel` reports the physical path, while every path
 * it is compared against — the project directory, an integration's contributed
 * edit — keeps whatever spelling the caller used, and `path.resolve` does not
 * resolve symlinks. On macOS that is routine (`/tmp` → `/private/tmp`), and the
 * two never match: a file plainly inside the repo reads as outside it.
 *
 * Both sides describe the same directory, so the root is the project directory
 * with as many segments removed as separate them physically.
 */
async function inCallerSpelling(gitRoot: string, projectDir: string): Promise<string> {
  let physicalProject: string;
  try {
    physicalProject = await fsp.realpath(projectDir);
  } catch {
    // A project that doesn't exist yet: `findGitRoot` fell back to walking for
    // `.git` from the same spelling, so the two already agree.
    return gitRoot;
  }
  const depth = path.relative(gitRoot, physicalProject);
  if (depth.startsWith('..') || path.isAbsolute(depth)) {
    return gitRoot;
  }
  const segments = depth === '' ? 0 : depth.split(path.sep).length;
  let root = path.resolve(projectDir);
  for (let i = 0; i < segments; i++) {
    root = path.dirname(root);
  }
  return root;
}
