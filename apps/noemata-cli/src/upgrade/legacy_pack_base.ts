import fs from 'node:fs/promises';
import path from 'node:path';
import type { File } from '@noemata/cwd/file_system';
import { parsePackManifest } from '@noemata/frames-store/pack_manifest.ts';
import { framePackPaths } from '../init/frame_pack_paths.ts';
import { isObject } from './helpers/authored_json.ts';
import { UpgradeError } from './upgrade_errors.ts';

/** Accepts a legacy local install manifest for a shared pack only when its hashes match the served files. */
export async function readLegacyPackBase(
  workspace: string,
  packDir: string,
  files: readonly File[],
): Promise<string | null> {
  const file = path.join(framePackPaths(workspace, packDir).cacheDir, '.pack.json');
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  const value: unknown = JSON.parse(text);
  // Pre-manifest-publication installers recorded hashes without a package version.
  if (!isObject(value)) {
    throw new UpgradeError(`Invalid pack manifest: ${file}`);
  }
  const manifest = parsePackManifest(JSON.stringify({ version: 'legacy', ...value }), file);
  const served = new Map(files.map((file) => [file.path, file.hash]));
  const mismatched = manifest.files.filter(
    (entry) => served.get(`@frames/${packDir}/${entry.path}`) !== entry.sha256,
  );
  if (mismatched.length > 0) {
    throw new UpgradeError(
      `The deployment has no published manifest for @frames/${packDir}, and ${file} does not match its served files. Restore the original install manifest before upgrading. First mismatch: ${mismatched[0]!.path}.`,
    );
  }
  return text;
}
