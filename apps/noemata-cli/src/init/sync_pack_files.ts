import fsp from 'node:fs/promises';
import path from 'node:path';
import { PACK_MANIFEST_FILENAME, parsePackManifest } from '@noemata/frames-store/pack_manifest.ts';
import { findGitRoot } from '../project/find_git_root.ts';
import { dirExists } from '../util/dir_exists.ts';
import { framePackPaths, listMaterializedFramePackDirs } from './frame_pack_paths.ts';
import { writePackGitignore } from './pack_gitignore.ts';
import { writePackFile } from './pack_io.ts';

/**
 * Synchronize each materialized pack's generated `.gitignore` and published
 * manifest from its recorded manifest under `.data/packs/<pack dir>/`:
 *
 * - The pack's generated `.gitignore`, which names the files the pack
 *   installed (`writePackGitignore`). Written only inside a git repository.
 * - The published manifest at `@frames/<pack dir>/.pack.json`, which holds the
 *   bytes of the `.data` manifest. The frame store reads it to tell which files
 *   a pack installed. A `.data` manifest that does not parse, such as one from
 *   a build that recorded no `version`, is not published until the next
 *   install rewrites it.
 *
 * The integration install runs this for every materialized pack, including a
 * pack the run did not install and a pack whose integration is no longer
 * enabled. Generated files are removed from a pack directory without a
 * recorded manifest. The install has already written every enabled pack, so a
 * recorded manifest whose pack directory is gone belongs to a pack the user
 * deleted: the sync removes that manifest and writes nothing under `@frames/`.
 */
export async function syncPackFiles(projectDir: string): Promise<void> {
  // Outside a git repository there is nothing to ignore for, and a pack
  // directory shouldn't carry a `.gitignore` it never asked for — the same rule
  // `updateGitignore` applies to the project's own file.
  const [inGitRepo, packDirs] = await Promise.all([
    findGitRoot(projectDir).then((root) => root !== null),
    listMaterializedFramePackDirs(projectDir),
  ]);

  await Promise.all(
    packDirs.map(async (packDir) => {
      const { installDir, cacheDir } = framePackPaths(projectDir, packDir);
      if (!(await dirExists(installDir))) {
        await fsp.rm(cacheDir, { recursive: true, force: true });
        return;
      }
      const recorded = await readRecordedManifest(cacheDir);
      const published = path.join(installDir, PACK_MANIFEST_FILENAME);
      await Promise.all([
        writePackGitignore(installDir, inGitRepo ? (recorded?.paths ?? []) : []),
        recorded?.publishable
          ? writePackFile(installDir, { relPath: PACK_MANIFEST_FILENAME, contents: recorded.bytes })
          : fsp.rm(published, { force: true }),
      ]);
    }),
  );
}

interface RecordedManifest {
  bytes: Buffer;
  /** The installed files, pack-relative. */
  paths: string[];
  /** Whether the manifest parses as a published `PackManifest`. */
  publishable: boolean;
}

/** Reads the recorded manifest, or returns `null` when it is missing or invalid JSON. */
async function readRecordedManifest(cacheDir: string): Promise<RecordedManifest | null> {
  const file = path.join(cacheDir, PACK_MANIFEST_FILENAME);
  let bytes: Buffer;
  let value: { files?: { path: string }[] };
  try {
    bytes = await fsp.readFile(file);
    value = JSON.parse(bytes.toString('utf-8')) as { files?: { path: string }[] };
  } catch {
    return null;
  }
  let publishable = true;
  try {
    parsePackManifest(bytes.toString('utf-8'), file);
  } catch {
    publishable = false;
  }
  return { bytes, paths: (value.files ?? []).map((entry) => entry.path), publishable };
}
