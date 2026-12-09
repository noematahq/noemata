import path from 'node:path';
import { readJSONManifest } from '../init/pack_io.ts';

/**
 * The absolute path of the `noemata` bin in the package at {@link packageDir}
 * (for example `<dir>/node_modules/noemata`), or `undefined` when the package
 * or its bin is missing.
 */
export async function noemataPackageEntry(packageDir: string): Promise<string | undefined> {
  const manifest = await readJSONManifest<{ bin?: { noemata?: string } }>(
    packageDir,
    'package.json',
  );
  const declared = manifest?.bin?.noemata;
  return declared === undefined ? undefined : path.resolve(packageDir, declared);
}
