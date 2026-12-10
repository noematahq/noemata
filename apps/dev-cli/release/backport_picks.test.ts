import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import { cherryPick, nonPatchChangesets, pickedCommits } from './backport_picks.mts';
import { ReleaseError } from './release_errors.mts';

/** Commits `files` on the checked-out branch of `dir` and returns the commit. */
function commit(dir: string, message: string, files: Record<string, string>): string {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), content);
  }
  git(dir, 'add', '--all');
  git(dir, 'commit', '--quiet', '--message', message);
  return git(dir, 'rev-parse', 'HEAD');
}

/** A repository with a `release` branch cut from the first commit of `main`. */
function repository(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-picks-'));
  git(dir, 'init', '--quiet', '--initial-branch', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  commit(dir, 'Release', { 'a.txt': 'released\n' });
  git(dir, 'branch', 'release');
  return dir;
}

describe('cherryPick', () => {
  it('records the source of each pick, including one that changes nothing', () => {
    const dir = repository();
    const fix = commit(dir, 'Fix b', { 'b.txt': 'fixed\n' });
    const other = commit(dir, 'Fix c', { 'c.txt': 'fixed\n' });
    git(dir, 'switch', '--quiet', 'release');
    commit(dir, 'Fix c by hand', { 'c.txt': 'fixed\n' });

    cherryPick(dir, fix, 'retry');
    cherryPick(dir, other, 'retry');
    expect({
      picked: [...pickedCommits(dir, 'main~2..HEAD')].sort(),
      subjects: git(dir, 'log', '--format=%s', 'main~2..HEAD'),
    }).toEqual({
      picked: [fix, other].sort(),
      subjects: 'Fix c\nFix b\nFix c by hand',
    });
  });

  it('stops on a conflict and names the command to run again', () => {
    const dir = repository();
    const fix = commit(dir, 'Change a', { 'a.txt': 'changed on main\n' });
    git(dir, 'switch', '--quiet', 'release');
    commit(dir, 'Change a differently', { 'a.txt': 'changed on release\n' });

    let caught: unknown;
    try {
      cherryPick(dir, fix, 'pnpm release:backport');
    } catch (error) {
      caught = error;
    }
    expect(ReleaseError.is(caught) ? caught.message.split('\n')[0] : caught).toBe(
      `The cherry-pick of ${fix.slice(0, 12)} stopped in ${dir}. Resolve the conflict there, run \`git cherry-pick --continue\`, then run \`pnpm release:backport\` again. \`git cherry-pick --abort\` gives the pick up.`,
    );
  });
});

describe('nonPatchChangesets', () => {
  it('lists the added changesets with a minor or major bump', () => {
    const dir = repository();
    const patch = commit(dir, 'Patch', {
      '.changeset/fix.md': "---\n'noemata': patch\n---\n\nA minor fix.\n",
    });
    const minor = commit(dir, 'Minor', {
      '.changeset/feature.md':
        "---\n'noemata': patch\n'@noemata/integrations': minor\n---\n\nA feature.\n",
      '.changeset/README.md': 'minor\n',
    });
    expect({
      patch: nonPatchChangesets(dir, patch),
      minor: nonPatchChangesets(dir, minor),
    }).toEqual({ patch: [], minor: ['.changeset/feature.md'] });
  });
});
