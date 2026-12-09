import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import { findGitRoot } from './find_git_root.ts';

describe('findGitRoot', () => {
  let workRoot: string;
  const savedGitDir = process.env.GIT_DIR;

  beforeEach(async () => {
    workRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'find-git-root-'));
  });

  afterEach(async () => {
    if (savedGitDir === undefined) {
      delete process.env.GIT_DIR;
    } else {
      process.env.GIT_DIR = savedGitDir;
    }
    await fsp.rm(workRoot, { recursive: true, force: true });
  });

  it('resolves the nearest ancestor containing a .git from a nested dir', async () => {
    const repo = path.join(workRoot, 'repo');
    const nested = path.join(repo, 'a', 'b');
    await fsp.mkdir(path.join(repo, '.git'), { recursive: true });
    await fsp.mkdir(nested, { recursive: true });

    expect(await fsp.realpath((await findGitRoot(nested))!)).toBe(await fsp.realpath(repo));
  });

  it('returns null when no .git exists up the tree', async () => {
    const lonely = path.join(workRoot, 'no-repo', 'deep');
    await fsp.mkdir(lonely, { recursive: true });

    expect(await findGitRoot(lonely)).toBeNull();
  });

  it('ignores an ambient GIT_DIR (e.g. when invoked from a git hook)', async () => {
    // A git hook (pre-push, etc.) exports GIT_DIR into every child. Left
    // unstripped, `git rev-parse --show-toplevel` honours it and resolves
    // the hook's repo instead of the dir we asked about — anchoring
    // installs in the wrong place. findGitRoot must resolve the root that
    // actually contains `nested`, independent of the ambient git env.
    const other = path.join(workRoot, 'other');
    await fsp.mkdir(other, { recursive: true });
    git(other, 'init', '--quiet');
    process.env.GIT_DIR = path.join(other, '.git');

    const repo = path.join(workRoot, 'repo');
    const nested = path.join(repo, 'a', 'b');
    await fsp.mkdir(path.join(repo, '.git'), { recursive: true });
    await fsp.mkdir(nested, { recursive: true });

    expect(await fsp.realpath((await findGitRoot(nested))!)).toBe(await fsp.realpath(repo));
  });
});
