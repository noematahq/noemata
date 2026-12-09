import type { FileEntry, FileRead } from '../file_system/file.ts';
import { isUnservedDotPath } from '../file_store/dot_path.ts';
import {
  FileDeletedError,
  FileNotFoundError,
  UnservedPathError,
} from '../file_system/file_errors.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import type { FileLayer } from './file_layer.ts';
import { isTombstone, type TreeEntry } from './tree.ts';

/**
 * `read` for a layer that addresses contents by hash only: the entries with
 * a hash go to `readAt`, and the current entries come from a listing of their
 * paths first. Results keep the order of `entries`. Paths that
 * `isUnservedDotPath` matches are refused, also when addressed by hash.
 */
export async function readWithListing(
  layer: Pick<FileLayer, 'list'>,
  readAt: (entries: readonly FileEntry[], signal: AbortSignal) => Promise<RevisionReadResult[]>,
  entries: readonly FileRead[],
  signal: AbortSignal,
): Promise<RevisionReadResult[]> {
  const current = entries
    .filter((entry) => entry.hash === null && !isUnservedDotPath(entry.path))
    .map((entry) => entry.path);
  const tree = new Map<string, TreeEntry>();
  if (current.length > 0) {
    const listed = await layer.list({ patterns: current, exclude: [] }, null, signal);
    if (listed !== 'unchanged') {
      listed.tree.entries.forEach((entry, path) => tree.set(path, entry));
    }
  }
  const results: (RevisionReadResult | null)[] = entries.map(() => null);
  const addressed = entries.flatMap((entry, index): { index: number; entry: FileEntry }[] => {
    if (isUnservedDotPath(entry.path)) {
      results[index] = { error: new UnservedPathError(entry.path) };
      return [];
    }
    if (entry.hash !== null) {
      return [{ index, entry: { path: entry.path, hash: entry.hash } }];
    }
    const found = tree.get(entry.path);
    if (found === undefined) {
      results[index] = { error: new FileNotFoundError(entry.path) };
      return [];
    }
    if (isTombstone(found)) {
      results[index] = { error: new FileDeletedError(entry.path) };
      return [];
    }
    return [{ index, entry: found }];
  });
  if (addressed.length > 0) {
    const read = await readAt(
      addressed.map(({ entry }) => entry),
      signal,
    );
    addressed.forEach(({ index }, slot) => {
      results[index] = read[slot]!;
    });
  }
  return results.map((result) => result ?? { error: new FileNotFoundError() });
}
