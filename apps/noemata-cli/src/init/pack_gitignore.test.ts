import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import { PACK_MANIFEST_FILENAME } from '@noemata/frames-store/pack_manifest.ts';
import { ROOT_LAYER_PACK_ID } from '@noemata/frames/shared/store/core_packs.ts';
import { updateGitignore } from '../project/update_gitignore.ts';
import { isIgnored } from '../testing/git.ts';
import { framePackPaths } from './frame_pack_paths.ts';
import { syncPackFiles } from './sync_pack_files.ts';

/** The files a pack ships, as its manifest records them. */
const PACK_FILES = [
  'index.frame.json',
  'services/index.frame.json',
  'services/{ServiceName}/index.frame.json',
  'services/{ServiceName}/logs.page.json',
  'docs/index.md',
];

const PACK_ID = 'otel';
const PACK_DIR = `@${PACK_ID}`;

describe('syncPackFiles: .gitignore', () => {
  let root: string;
  let installDir: string;
  let cacheDir: string;

  /** A path inside the pack, relative to the project root — what git is asked about. */
  const inPack = (rel: string): string => `@frames/${PACK_DIR}/${rel}`;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-pack-gi-'));
    ({ installDir, cacheDir } = framePackPaths(root, PACK_DIR));
    await fsp.mkdir(installDir, { recursive: true });
    git(root, 'init', '--quiet');
    // The project block and the pack's own list are both in force in a real
    // project, so `.local` coverage is asserted against the two together.
    await updateGitignore(root);
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  /** Record `relPaths` as what the installer last wrote for the pack. */
  async function writeManifest(relPaths: readonly string[]): Promise<void> {
    await fsp.mkdir(cacheDir, { recursive: true });
    await fsp.writeFile(
      path.join(cacheDir, PACK_MANIFEST_FILENAME),
      JSON.stringify({
        integrationId: PACK_ID,
        files: relPaths.map((relPath) => ({ path: relPath, sha256: 'x'.repeat(64) })),
      }),
      'utf-8',
    );
  }

  async function write(rel: string): Promise<void> {
    const abs = path.join(installDir, rel);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, '{}', 'utf-8');
  }

  function hasGitignore(): Promise<boolean> {
    return fsp.access(path.join(installDir, '.gitignore')).then(
      () => true,
      () => false,
    );
  }

  it('ignores the pack’s own files and itself, and nothing else', async () => {
    await writeManifest(PACK_FILES);
    await syncPackFiles(root);
    await Promise.all([
      ...PACK_FILES.map(write),
      write('.pack.json'),
      // Everything a user may add beside a managed base: a concrete route
      // shadowing the parameterized sibling, overlays, and a fresh frame.
      write('services/redis/index.frame.json'),
      write('services/redis/logs.page.json'),
      write('services/{ServiceName}/index.frame.overrides.json'),
      write('services/{ServiceName}/.local/notes.frame.json'),
      write('my-dashboard.frame.json'),
    ]);

    const verdicts = Object.fromEntries(
      [
        ...PACK_FILES,
        '.gitignore',
        '.pack.json',
        'services/redis/index.frame.json',
        'services/redis/logs.page.json',
        'services/{ServiceName}/index.frame.overrides.json',
        'services/{ServiceName}/.local/notes.frame.json',
        'my-dashboard.frame.json',
      ].map((rel) => [rel, isIgnored(root, inPack(rel))] as const),
    );

    expect(verdicts).toEqual({
      // Reinstalled from source on every integration install, so never committed.
      'index.frame.json': true,
      'services/index.frame.json': true,
      'services/{ServiceName}/index.frame.json': true,
      'services/{ServiceName}/logs.page.json': true,
      'docs/index.md': true,
      // Regenerated with the pack, so neither is committed.
      '.gitignore': true,
      '.pack.json': true,
      // The user's, in the same directory — version-controlled, no `.gitignore`
      // edit needed. The concrete route is the case a shape-based pack ignore
      // could not express.
      'services/redis/index.frame.json': false,
      'services/redis/logs.page.json': false,
      'services/{ServiceName}/index.frame.overrides.json': false,
      'my-dashboard.frame.json': false,
      // A `.local` directory stays unversioned, from the project-level block.
      'services/{ServiceName}/.local/notes.frame.json': true,
    });
  });

  it('ignores core files and tracks user routes in the root layer', async () => {
    const layer = framePackPaths(root, ROOT_LAYER_PACK_ID);
    await fsp.mkdir(layer.cacheDir, { recursive: true });
    await fsp.writeFile(
      path.join(layer.cacheDir, PACK_MANIFEST_FILENAME),
      JSON.stringify({
        integrationId: ROOT_LAYER_PACK_ID,
        files: [{ path: 'detections/index.frame.json', sha256: 'x'.repeat(64) }],
      }),
      'utf-8',
    );
    await Promise.all(
      ['detections/index.frame.json', 'notes/index.page.json'].map(async (rel) => {
        await fsp.mkdir(path.dirname(path.join(layer.installDir, rel)), { recursive: true });
        await fsp.writeFile(path.join(layer.installDir, rel), '{}', 'utf-8');
      }),
    );

    await syncPackFiles(root);

    expect(
      Object.fromEntries(
        ['detections/index.frame.json', 'notes/index.page.json'].map(
          (rel) => [rel, isIgnored(root, `@frames/+/${rel}`)] as const,
        ),
      ),
    ).toEqual({ 'detections/index.frame.json': true, 'notes/index.page.json': false });
  });

  it('tracks a file whose name only looks like a pack file', async () => {
    // Patterns are anchored to the pack root, so a same-named file elsewhere in
    // the tree is the user's.
    await writeManifest(['index.frame.json']);
    await syncPackFiles(root);
    await write('services/index.frame.json');

    expect(isIgnored(root, inPack('services/index.frame.json'))).toBe(false);
  });

  it('drops a file upstream no longer ships', async () => {
    await writeManifest(PACK_FILES);
    await syncPackFiles(root);

    await writeManifest(PACK_FILES.filter((rel) => rel !== 'docs/index.md'));
    await syncPackFiles(root);
    await write('docs/index.md');

    // The user is free to keep (and commit) the file the pack abandoned.
    expect(isIgnored(root, inPack('docs/index.md'))).toBe(false);
  });

  it('covers a pack this run did not install', async () => {
    // The repair case: an upgraded project whose root `.gitignore` no longer
    // carries the old blanket pack rule, installed without a collector, so
    // nothing reaches the pack installer. The manifest from
    // the last install is enough.
    await writeManifest(PACK_FILES);
    await write('index.frame.json');

    await syncPackFiles(root);

    expect(isIgnored(root, inPack('index.frame.json'))).toBe(true);
  });

  it('removes a stale file from a pack dir with no manifest', async () => {
    // `.data/` is disposable — wiped by hand, absent on a fresh clone. Without a
    // manifest nothing there is Noemata's to ignore, so the whole directory is
    // the user's.
    await writeManifest(PACK_FILES);
    await syncPackFiles(root);
    await fsp.rm(cacheDir, { recursive: true, force: true });

    await syncPackFiles(root);
    await write('index.frame.json');

    expect(await hasGitignore()).toBe(false);
    expect(isIgnored(root, inPack('index.frame.json'))).toBe(false);
  });

  it('leaves a project outside a git repository alone', async () => {
    const bare = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-pack-gi-nogit-'));
    try {
      await fsp.mkdir(framePackPaths(bare, PACK_DIR).installDir, { recursive: true });
      await fsp.mkdir(framePackPaths(bare, PACK_DIR).cacheDir, { recursive: true });
      await fsp.writeFile(
        path.join(framePackPaths(bare, PACK_DIR).cacheDir, PACK_MANIFEST_FILENAME),
        JSON.stringify({ integrationId: PACK_ID, files: [{ path: 'a.frame.json', sha256: 'x' }] }),
        'utf-8',
      );

      await syncPackFiles(bare);

      // Nothing to ignore for, so no pack carries a file it never asked for.
      await expect(
        fsp.access(path.join(framePackPaths(bare, PACK_DIR).installDir, '.gitignore')),
      ).rejects.toThrow();
    } finally {
      await fsp.rm(bare, { recursive: true, force: true });
    }
  });
});
