import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import { ChangedFilesError } from './changed_files_errors.ts';
import { collectChangedFiles, type ChangedFilesBase } from './collect_changed_files.ts';

let rootDir: string;

function write(file: string, content: string): void {
  mkdirSync(path.dirname(path.join(rootDir, file)), { recursive: true });
  writeFileSync(path.join(rootDir, file), content);
}

function commit(message: string): void {
  git(rootDir, 'add', '--all');
  git(rootDir, 'commit', '--quiet', '--message', message);
}

/** The changed files as sorted paths relative to the repository. */
function changed(base: string | ChangedFilesBase, head: string | null): string[] {
  return collectChangedFiles({
    rootDir,
    base: typeof base === 'string' ? { mergeBaseWith: base } : base,
    head,
  })
    .map((file) => path.relative(rootDir, file))
    .sort();
}

beforeAll(() => {
  rootDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'noemata-changed-files-')));
  git(rootDir, 'init', '--quiet', '--initial-branch=main');
  write('kept.ts', 'kept');
  write('renamed_from.ts', 'a module that a later commit renames\n'.repeat(20));
  write('deleted.ts', 'deleted');
  commit('base');
  git(rootDir, 'checkout', '--quiet', '-b', 'feature');
  write('committed.ts', 'committed');
  renameSync(path.join(rootDir, 'renamed_from.ts'), path.join(rootDir, 'renamed_to.ts'));
  rmSync(path.join(rootDir, 'deleted.ts'));
  commit('feature');
  git(rootDir, 'tag', 'first');
  git(rootDir, 'checkout', '--quiet', '-b', 'moved', 'main');
  write('moved.ts', 'a commit on main after the branch point');
  commit('moved');
  git(rootDir, 'checkout', '--quiet', 'feature');
  write('src/tab\there "quoted" ünï.ts', 'unusual name');
  commit('unusual name');
  write('staged.ts', 'staged');
  git(rootDir, 'add', 'staged.ts');
  write('kept.ts', 'modified');
  write('untracked.ts', 'untracked');
});

afterAll(() => {
  rmSync(rootDir, { recursive: true, force: true });
});

describe('collectChangedFiles', () => {
  it('lists the commits of `head`, with both paths of a rename and deleted files', () => {
    expect(changed('main', 'first')).toEqual([
      'committed.ts',
      'deleted.ts',
      'renamed_from.ts',
      'renamed_to.ts',
    ]);
  });

  it('lists paths that Git would quote as they are written', () => {
    expect(changed('first', 'feature')).toEqual(['src/tab\there "quoted" ünï.ts']);
  });

  it('adds staged, unstaged, and untracked files for a `null` head', () => {
    expect(changed('feature', null)).toEqual(['kept.ts', 'staged.ts', 'untracked.ts']);
  });

  it('compares the trees for a commit base, and from the branch point for a ref', () => {
    expect({
      commit: changed({ commit: 'moved' }, 'first'),
      mergeBaseWith: changed({ mergeBaseWith: 'moved' }, 'first'),
    }).toEqual({
      commit: ['committed.ts', 'deleted.ts', 'moved.ts', 'renamed_from.ts', 'renamed_to.ts'],
      mergeBaseWith: ['committed.ts', 'deleted.ts', 'renamed_from.ts', 'renamed_to.ts'],
    });
  });

  it('throws when Git cannot resolve the base', () => {
    expect(() => changed('no-such-ref', null)).toThrow(ChangedFilesError);
  });
});
