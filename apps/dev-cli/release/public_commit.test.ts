import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import { preparePublicCommit } from './public_commit.mts';

/** Creates a repository with one commit per entry of `files`, each holding that content. */
function repository(name: string, files: readonly string[]): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), `release-${name}-`));
  git(dir, 'init', '--quiet', '--initial-branch', 'main');
  for (const content of files) {
    writeFileSync(path.join(dir, 'README.md'), content);
    git(dir, 'add', '--all');
    git(dir, 'commit', '--quiet', '--message', content);
  }
  return dir;
}

describe('preparePublicCommit', () => {
  it('adds the release tree as one commit on the public history', () => {
    const published = mkdtempSync(path.join(os.tmpdir(), 'release-public-'));
    git(published, 'clone', '--quiet', '--bare', repository('seed', ['release 1']), '.');
    const development = repository('development', ['work a', 'work b', 'release 2']);
    const clone = mkdtempSync(path.join(os.tmpdir(), 'release-clone-'));
    git(clone, 'clone', '--quiet', published, '.');
    const releaseCommit = git(development, 'rev-parse', 'HEAD');
    const options = { clone, source: development, releaseCommit, message: 'Release 2' };

    const created = preparePublicCommit(options);
    const tip = git(published, 'rev-parse', 'HEAD');
    expect({
      pushed: created.pushed,
      history: git(clone, 'log', '--format=%s|%an|%P', created.commit),
      tree: git(clone, 'rev-parse', `${created.commit}^{tree}`),
      checkedOut: git(clone, 'rev-parse', 'HEAD'),
    }).toEqual({
      pushed: false,
      history: `Release 2|Test|${tip}\nrelease 1|Test|`,
      tree: git(development, 'rev-parse', `${releaseCommit}^{tree}`),
      checkedOut: created.commit,
    });

    // A run that stopped before the push finds the same commit.
    expect(preparePublicCommit(options)).toEqual(created);

    git(clone, 'push', '--quiet', 'origin', `${created.commit}:refs/heads/main`);
    git(clone, 'fetch', '--quiet', 'origin');
    expect(preparePublicCommit(options)).toEqual({ commit: created.commit, pushed: true });
  });
});
