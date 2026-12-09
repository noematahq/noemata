import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import { isOutsideRoot } from './is_outside_root.ts';
import { resolveRepoRoot } from './repo_root.ts';

let workRoot: string;

beforeEach(async () => {
  workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-repo-root-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fsp.rm(workRoot, { recursive: true, force: true });
});

describe('resolveRepoRoot', () => {
  it('falls back to the project directory outside a git tree', async () => {
    expect(await resolveRepoRoot(workRoot)).toBe(workRoot);
  });

  it('returns the repository root for a project nested in it', async () => {
    git(workRoot, 'init', '--quiet');
    const nested = path.join(workRoot, 'apps/obs');
    await fsp.mkdir(nested, { recursive: true });

    expect(await resolveRepoRoot(nested)).toBe(path.resolve(workRoot));
  });

  /**
   * `git rev-parse --show-toplevel` reports the physical path while every path
   * compared against it keeps the caller's spelling, and `path.resolve` does
   * not resolve symlinks. Routine on macOS, where `$TMPDIR` lives under a
   * symlinked `/var`: a file plainly inside the repo read as outside it.
   */
  it('answers in the caller’s spelling, not git’s realpath', async () => {
    git(workRoot, 'init', '--quiet');

    const root = await resolveRepoRoot(workRoot);

    expect(root).toBe(path.resolve(workRoot));
    expect(isOutsideRoot(root, path.join(workRoot, '.claude/settings.json'))).toBe(false);
  });

  /**
   * A tracked `$HOME` is an ordinary dotfiles setup. Treating it as the
   * boundary would pull every host-level config file inside it, so
   * `--no-external-edits` would stop protecting the files it exists for.
   */
  it('never returns the home directory or an ancestor of it', async () => {
    const home = await fsp.realpath(workRoot);
    git(home, 'init', '--quiet');
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    const projectDir = path.join(home, 'dev/obs');
    await fsp.mkdir(projectDir, { recursive: true });

    const root = await resolveRepoRoot(projectDir);

    expect(root).toBe(projectDir);
    expect(isOutsideRoot(root, path.join(home, '.claude/settings.json'))).toBe(true);
  });
});
