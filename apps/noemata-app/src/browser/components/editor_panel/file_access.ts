import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { overlayPathFor } from '@noemata/frames-store/file_kinds.ts';
import { isPackManifestPath } from '@noemata/frames-store/pack_manifest.ts';
import { PackManifestInvalidError } from '@noemata/frames-store/pack_manifest_errors.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';

/**
 * Whether the editor may save a file.
 *
 * - `writable`: a layer accepts writes to the file.
 * - `no_writable_layer`: no layer of the working directory accepts writes to
 *   the file, such as in a read-only workspace.
 * - `managed`: a published pack manifest lists the file. An integration install
 *   replaces the file, so changes belong in its overlay at `overlayPath`, or
 *   nowhere when the file's kind takes no overlay (`null`).
 * - `pack_manifest`: the file is a published pack manifest (`.pack.json`),
 *   which the integration install writes.
 */
export type FileAccess =
  | { type: 'writable' }
  | { type: 'no_writable_layer' }
  | { type: 'managed'; integrationId: string; overlayPath: string | null }
  | { type: 'pack_manifest' };

/** A {@link FileAccess} under which the editor may not save. */
export type ReadOnlyAccess = Exclude<FileAccess, { type: 'writable' }>;

/** Returns the {@link FileAccess} of a workspace path. */
export type ResolveFileAccess = (path: string) => Promise<FileAccess>;

/**
 * Resolves file access from the layers' write scopes and the published pack
 * manifests. A manifest that does not parse leaves the file writable;
 * validation reports the manifest.
 */
export function createFileAccess(
  directory: Pick<LayeredWorkingDirectory, 'acceptsWrites'>,
  frameStore: Pick<FrameStore, 'packOf'>,
): ResolveFileAccess {
  return async (path) => {
    if (!directory.acceptsWrites(path)) {
      return { type: 'no_writable_layer' };
    }
    if (isPackManifestPath(path)) {
      return { type: 'pack_manifest' };
    }
    const pack = await frameStore.packOf(path).catch((error: unknown) => {
      if (PackManifestInvalidError.is(error)) {
        return null;
      }
      throw error;
    });
    return pack === null
      ? { type: 'writable' }
      : { type: 'managed', integrationId: pack.integrationId, overlayPath: overlayPathFor(path) };
  };
}
