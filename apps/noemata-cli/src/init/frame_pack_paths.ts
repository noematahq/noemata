import fsp from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { ROOT_LAYER_PACK_ID } from '@noemata/frames/shared/store/core_packs.ts';
import { PACK_MANIFEST_FILENAME, type PackManifest } from '@noemata/frames-store/pack_manifest.ts';
import { PACKS_DIR, STATE_DIR } from '../project/project_paths.ts';
import { readJSONManifest } from './pack_io.ts';

/**
 * Where an installed frame pack lives, and what Noemata recorded about it.
 * Shared by the installer and by `syncPackFiles`, which both answer the
 * same question — which files in a pack directory are Noemata's — from the
 * manifest.
 *
 * A pack directory is named relative to `@frames/`. The integrations Noemata
 * ships install at `@<id>` and the root layer at `+`. An integration from
 * another package installs at the name the project gave that package, which
 * never starts with `@`.
 */

const FRAMES_DIR = '@frames';

/** The directory, relative to `@frames/`, of a pack Noemata ships under `id`. */
export function shippedPackDir(id: string): string {
  return id === ROOT_LAYER_PACK_ID ? id : `@${id}`;
}

/**
 * A pack's two directories: `@frames/<pack dir>/` where it materializes, and
 * `.data/packs/<pack dir>/` holding the manifest of what was last installed there.
 */
export function framePackPaths(
  projectDir: string,
  packDir: string,
): { installDir: string; cacheDir: string } {
  return {
    installDir: path.join(projectDir, FRAMES_DIR, packDir),
    cacheDir: path.join(projectDir, STATE_DIR, PACKS_DIR, packDir),
  };
}

/** The manifest the CLI records under `.data/packs/<pack dir>/` for each install. */
export interface RecordedPackManifest extends PackManifest {
  /**
   * The newest deployment schema version of the build that installed the pack.
   * Absent in a manifest that a build before this field recorded.
   */
  schemaVersion?: number;
}

/**
 * The manifest of what was last installed at `packDir`, or `null` when there
 * is none — an adopted pack, or one whose disposable `.data/` was wiped.
 */
export function readFramePackManifest(
  projectDir: string,
  packDir: string,
): Promise<RecordedPackManifest | null> {
  const { cacheDir } = framePackPaths(projectDir, packDir);
  return readJSONManifest<RecordedPackManifest>(cacheDir, PACK_MANIFEST_FILENAME);
}

/** Pack directories under `dir` that hold a manifest, relative to `dir`. */
async function manifestDirs(dir: string, prefix: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const nested = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) =>
        manifestDirs(
          path.join(dir, entry.name),
          prefix === '' ? entry.name : `${prefix}/${entry.name}`,
        ),
      ),
  );
  const own = entries.some((entry) => entry.name === PACK_MANIFEST_FILENAME) && prefix !== '';
  return [...(own ? [prefix] : []), ...nested.flat()];
}

/**
 * Pack directories materialized under `@frames/`, whether or not their
 * integration is still enabled — or still known. The integration install has to keep every
 * materialized pack consistent, not just the ones this run installs.
 *
 * Every top-level `@<id>` directory is a pack, because `@` is reserved for the
 * packs Noemata ships. Any other directory under `@frames/` may hold the
 * user's own frames, so it counts only when an install recorded a manifest for
 * it under `.data/packs/`.
 */
export async function listMaterializedFramePackDirs(projectDir: string): Promise<string[]> {
  const [entries, recorded] = await Promise.all([
    fsp.readdir(path.join(projectDir, FRAMES_DIR)).catch(() => [] as string[]),
    manifestDirs(path.join(projectDir, STATE_DIR, PACKS_DIR), ''),
  ]);
  const shipped = entries.filter((name) => name.startsWith('@'));
  return [...new Set([...shipped, ...recorded])];
}
