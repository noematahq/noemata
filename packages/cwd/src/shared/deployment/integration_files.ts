import {
  isPackManifestPath,
  packDirOf,
  parsePackManifest,
  type PackManifest,
} from '@noemata/frames-store/pack_manifest.ts';
import { PackManifestInvalidError } from '@noemata/frames-store/pack_manifest_errors.ts';
import type { DraftBases, DraftFileLayer } from '../file_layer/file_layer.ts';
import { isTombstone, type FileTombstone, type Tree } from '../file_layer/tree.ts';
import { throwBulkErrors } from '../file_system/bulk_errors.ts';
import { textContents } from '../file_system/file_contents.ts';
import type { FileEntry } from '../file_system/file.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import type { DeploymentHistory } from './deployment_history.ts';
import type { DraftListing } from './list_draft.ts';

/** Pack manifest paths and associated files found in a draft and served revision. */
export interface IntegrationFiles {
  /** Maps each integration path of the draft to the path of its pack manifest. */
  files: ReadonlyMap<string, string>;
  /**
   * Deletions the draft implies without an entry of its own: files a served
   * manifest lists that the draft has no entry for, when the draft deletes
   * that manifest or its manifest does not list them. A checkout that never
   * fetched a pack version lacks the files that version added.
   */
  deletions: readonly FileTombstone[];
  /**
   * Files that a changed draft manifest lists and that a materialized draft
   * leaves out of its listing because they are unchanged. Each has the hash
   * that the manifest records. The pack is published or kept with them.
   */
  members: readonly FileEntry[];
}

/**
 * Reads pack manifests and their associated paths. For each pack manifest path `M`
 * (`@frames/…/.pack.json`) in the draft or served revision, `files` includes:
 *
 * - `M`, when the draft has a file or a tombstone at `M`.
 * - Each file that the draft's manifest at `M` lists, when the draft's file
 *   has the hash that the manifest records. A materialized draft does not
 *   list an unchanged file, so a listed file without an entry whose base has
 *   that hash is one of `members`.
 * - Each file that the served manifest at `M` lists and the draft deletes or
 *   has no entry for, when the draft deleted `M` or the draft's manifest at
 *   `M` does not list the file. A draft without an entry at `M` has not
 *   changed `M`. A file without an entry is also one of `deletions`.
 *
 * An invalid manifest lists no files. If the draft manifest is invalid, files
 * listed only by the served manifest are excluded.
 */
export async function readIntegrationFiles(options: {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  listing: DraftListing;
  bases: DraftBases;
  served: Tree;
  signal: AbortSignal;
}): Promise<IntegrationFiles> {
  const { draft, history, listing, bases, served, signal } = options;
  const entries = listing.published;
  const drafted = [...entries.values()].flatMap((entry): FileEntry[] =>
    isPackManifestPath(entry.path) && !isTombstone(entry)
      ? [{ path: entry.path, hash: entry.hash }]
      : [],
  );
  const published = [...served.entries.values()].flatMap((entry): FileEntry[] =>
    isPackManifestPath(entry.path) ? [{ path: entry.path, hash: entry.hash }] : [],
  );
  const [draftReads, servedReads] = await Promise.all([
    draft.read(drafted, signal),
    history.read(published, signal),
  ]);
  const draftManifests = listedFilesOf(draftReads);
  const servedManifests = listedFilesOf(servedReads);
  const files = new Map(
    [...entries.keys()].filter(isPackManifestPath).map((path) => [path, path] as const),
  );
  const members: FileEntry[] = [];
  for (const [manifestPath, listed] of draftManifests) {
    for (const [path, sha256] of listed) {
      const entry = entries.get(path);
      // An unlisted file of a materialized draft has its base on disk.
      if (entry === undefined && draft.materialized && bases.get(path) === sha256) {
        members.push({ path, hash: sha256 });
        files.set(path, manifestPath);
      } else if (entry !== undefined && !isTombstone(entry) && entry.hash === sha256) {
        files.set(path, manifestPath);
      }
    }
  }
  const deletions: FileTombstone[] = [];
  for (const [manifestPath, listed] of servedManifests) {
    const manifest = entries.get(manifestPath);
    // A draft lists its changes, so a manifest it does not list is unchanged.
    const deletesManifest = manifest !== undefined && isTombstone(manifest);
    const draftListed = draftManifests.get(manifestPath);
    if (!deletesManifest && draftListed === undefined) {
      continue;
    }
    for (const path of listed.keys()) {
      const entry = entries.get(path);
      if (draftListed?.has(path) === true || (entry !== undefined && !isTombstone(entry))) {
        continue;
      }
      files.set(path, manifestPath);
      if (entry === undefined) {
        deletions.push({ path, deleted: true });
      }
    }
  }
  return { files, deletions, members };
}

/** Maps each parsed manifest path to the workspace paths and SHA-256 hashes it lists. */
function listedFilesOf(
  results: readonly RevisionReadResult[],
): Map<string, ReadonlyMap<string, string>> {
  throwBulkErrors(results.map((result) => ('file' in result ? { success: result.file } : result)));
  const manifests = new Map<string, ReadonlyMap<string, string>>();
  for (const result of results) {
    if (!('file' in result)) {
      continue;
    }
    const { path, contents } = result.file;
    let manifest: PackManifest;
    try {
      manifest = parsePackManifest(textContents(contents), path);
    } catch (error) {
      if (PackManifestInvalidError.is(error)) {
        continue;
      }
      throw error;
    }
    const dir = packDirOf(path);
    manifests.set(path, new Map(manifest.files.map((file) => [`${dir}${file.path}`, file.sha256])));
  }
  return manifests;
}
