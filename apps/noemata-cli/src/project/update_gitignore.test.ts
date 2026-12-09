import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import { isIgnored } from '../testing/git.ts';
import { updateGitignore } from './update_gitignore.ts';

describe('updateGitignore', () => {
  let root: string;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-gi-'));
    // `updateGitignore` only manages a `.gitignore` inside a git repository; a
    // bare `.git` dir is enough for the filesystem-walk fallback to anchor on.
    await fsp.mkdir(path.join(root, '.git'));
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  function readGitignore(): Promise<string> {
    return fsp.readFile(path.join(root, '.gitignore'), 'utf-8');
  }

  it('writes the managed block', async () => {
    await updateGitignore(root);
    const contents = await readGitignore();
    expect(contents).toContain('.data/');
    expect(contents).toContain('config/**');
    expect(contents).toContain('*.local/');
  });

  it('replaces the managed block in place rather than appending a second one', async () => {
    await updateGitignore(root);
    await updateGitignore(root);
    expect((await readGitignore()).match(/noemata managed \(do not edit\)/g)).toHaveLength(1);
  });

  it('preserves user entries outside the managed block', async () => {
    await fsp.writeFile(path.join(root, '.gitignore'), 'node_modules/\n', 'utf-8');
    await updateGitignore(root);
    expect(await readGitignore()).toContain('node_modules/');
  });

  it('leaves the frame packs to their own generated ignore file', async () => {
    // Ignoring `@frames/@*/` from here could only work by shape, which would
    // swallow the user's files inside a pack dir too — `syncPackGitignore`
    // names the pack's own files instead.
    await updateGitignore(root);
    expect(await readGitignore()).not.toContain('@frames');
  });
});

describe('updateGitignore — git check-ignore semantics', () => {
  let root: string;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-gi-git-'));
    git(root, 'init', '--quiet');
    await fsp.mkdir(path.join(root, '@frames/hello-world/.local'), { recursive: true });
    await fsp.mkdir(path.join(root, '@frames/ben.local'), { recursive: true });
    for (const rel of [
      '@frames/hello-world/index.frame.json',
      '@frames/hello-world/index.frame.overrides.json',
      '@frames/hello-world/index.frame.local.json',
      '@frames/hello-world/.local/notes.frame.json',
      '@frames/ben.local/index.frame.json',
      // Not an overlay — it only happens to carry the word.
      '@frames/hello-world/notes-overrides.md',
    ]) {
      await fsp.writeFile(path.join(root, rel), '{}', 'utf-8');
    }
    await updateGitignore(root);
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('tracks hand-authored frames and their overlays, and ignores the files in a local directory', async () => {
    const verdicts = Object.fromEntries(
      [
        '@frames/hello-world/index.frame.json',
        '@frames/hello-world/index.frame.overrides.json',
        '@frames/hello-world/notes-overrides.md',
        '@frames/hello-world/index.frame.local.json',
        '@frames/hello-world/.local/notes.frame.json',
        '@frames/ben.local/index.frame.json',
        'noemata.json',
        'noemata.local.json',
      ].map((rel) => [rel, isIgnored(root, rel)] as const),
    );

    expect(verdicts).toEqual({
      '@frames/hello-world/index.frame.json': false,
      '@frames/hello-world/index.frame.overrides.json': false,
      '@frames/hello-world/notes-overrides.md': false,
      // A `.local` token in a file name carries no locality.
      '@frames/hello-world/index.frame.local.json': false,
      // A directory whose name ends in `.local` is the user's unversioned data.
      '@frames/hello-world/.local/notes.frame.json': true,
      '@frames/ben.local/index.frame.json': true,
      'noemata.json': false,
      // The settings of one machine are never committed.
      'noemata.local.json': true,
    });
  });
});
