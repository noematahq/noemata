import { withAbort } from '@noemata/std/abort.ts';
import { ensureError } from '@noemata/std/error.ts';
import type { FileLayer } from '../file_layer/file_layer.ts';
import { throwBulkErrors } from '../file_system/bulk_errors.ts';
import type { File, FileEntry, FileRead } from '../file_system/file.ts';
import { FileDeletedError, FileNotFoundError } from '../file_system/file_errors.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import type { FileTreeEntry } from '../file_tree/file_tree.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import { contentKey, type FileContentCache } from './file_content_cache.ts';

export interface FileContentsOptions {
  /** The layers whose ids the entries name, highest precedence first. */
  layers: readonly FileLayer[];
  /** The id of the layer the current tree holds `path` at, or `null` when the tree does not hold the path. */
  listed: (path: string) => string | null;
  /** `null` where one process serves several identities, because cached contents bypass the store's access checks. */
  cache: FileContentCache | null;
  /** Ends the reads in flight. */
  signal: AbortSignal;
}

/** A read with the layers that may hold it, highest precedence first. */
interface LocatedRead {
  path: string;
  /** `null` for a read of the current contents. */
  hash: string | null;
  candidates: FileLayer[];
}

interface Pending {
  entry: LocatedRead;
  pending: PromiseWithResolvers<File>;
}

/**
 * Reads contents by path and hash. Tree entries address their recorded layer;
 * other hashed reads use the layer that listed the path. Hashed reads share
 * in-flight loads. Reads with a `null` hash search serving layers in precedence
 * order, stop at a tombstone, and cache the file found.
 */
export class FileContents {
  private readonly layers: readonly { layer: FileLayer; serves: (path: string) => boolean }[];
  private readonly listed: (path: string) => string | null;
  private readonly cache: FileContentCache | null;
  private readonly signal: AbortSignal;
  private readonly loading = new Map<string, Promise<File>>();
  private queue: Pending[] = [];

  constructor(options: FileContentsOptions) {
    this.layers = options.layers.map((layer) => ({
      layer,
      serves: createPathMatcher(layer.serves),
    }));
    this.listed = options.listed;
    this.cache = options.cache;
    this.signal = options.signal;
  }

  /** Reads every entry or throws an `AggregateError` of the failures. Results keep the order of `entries`. */
  async read(entries: readonly (FileRead | FileTreeEntry)[], signal: AbortSignal): Promise<File[]> {
    const results = await this.readEach(entries, signal);
    throwBulkErrors(
      results.map((result) => ('file' in result ? { success: result.file } : result)),
    );
    return results.flatMap((result) => ('file' in result ? [result.file] : []));
  }

  /** Reads every entry, reporting each failure in its place. Results keep the order of `entries`. */
  readEach(
    entries: readonly (FileRead | FileTreeEntry)[],
    signal: AbortSignal,
  ): Promise<RevisionReadResult[]> {
    signal.throwIfAborted();
    return withAbort(
      Promise.all(
        entries.map((entry) =>
          this.load(this.locate(entry)).then(
            (file): RevisionReadResult => ({ file }),
            (error: unknown): RevisionReadResult => ({ error: ensureError(error) }),
          ),
        ),
      ),
      signal,
    );
  }

  /** Stores contents a producer already holds, so a later read does not go to a layer. */
  put(files: readonly File[]): void {
    if (this.cache !== null && files.length > 0) {
      this.cache.putMany(files, this.signal).catch(() => {});
    }
  }

  /** Routes tree entries to their recorded layer and current-content reads through serving layers. */
  private locate(entry: FileRead | FileTreeEntry): LocatedRead {
    const id =
      'layer' in entry ? entry.layer : entry.hash === null ? null : this.listed(entry.path);
    const candidates =
      id === null
        ? this.layers.filter(({ serves }) => serves(entry.path)).map(({ layer }) => layer)
        : this.layers.filter(({ layer }) => layer.id === id).map(({ layer }) => layer);
    return { path: entry.path, hash: entry.hash, candidates };
  }

  private load(entry: LocatedRead): Promise<File> {
    const key = keyOf(entry);
    const loading = key === null ? undefined : this.loading.get(key);
    if (loading !== undefined) {
      return loading;
    }
    const pending = Promise.withResolvers<File>();
    // Every caller awaits the promise; this handler keeps a rejection from counting as unhandled first.
    pending.promise.catch(() => {});
    if (key !== null) {
      this.loading.set(key, pending.promise);
    }
    if (this.queue.length === 0) {
      queueMicrotask(() => void this.flush());
    }
    this.queue.push({ entry, pending });
    return pending.promise;
  }

  private async flush(): Promise<void> {
    const batch = this.queue;
    this.queue = [];
    try {
      const addressed = batch.filter(({ entry }) => entry.hash !== null);
      const cached =
        this.cache === null || addressed.length === 0
          ? null
          : await this.cache.getMany(
              addressed.map(({ entry }): FileEntry => ({ path: entry.path, hash: entry.hash! })),
              this.signal,
            );
      const hits = new Set<Pending>();
      addressed.forEach((read, index) => {
        const hit = cached?.[index];
        if (hit != null) {
          read.pending.resolve(hit);
          hits.add(read);
        }
      });
      const fetched = await this.fetch(batch.filter((read) => !hits.has(read)));
      // The readers have their files; a cache that cannot store them costs a later read.
      this.put(fetched);
    } catch (error) {
      // A settled promise ignores this, so only the loads that are still pending fail.
      batch.forEach(({ pending }) => pending.reject(ensureError(error)));
    } finally {
      for (const { entry } of batch) {
        const key = keyOf(entry);
        if (key !== null) {
          this.loading.delete(key);
        }
      }
    }
  }

  /**
   * Reads each pending entry from its first candidate layer, one call per
   * layer, and tries the next candidate for the entries that layer does not
   * hold. A tombstone, or no candidate left, is a `FileNotFoundError`.
   */
  private async fetch(reads: readonly Pending[]): Promise<File[]> {
    const fetched: File[] = [];
    let wave = reads.map((read) => ({ read, next: 0 }));
    while (wave.length > 0) {
      const groups = new Map<FileLayer, typeof wave>();
      for (const item of wave) {
        const layer = item.read.entry.candidates[item.next];
        if (layer === undefined) {
          item.read.pending.reject(new FileNotFoundError(item.read.entry.path));
          continue;
        }
        const group = groups.get(layer) ?? [];
        groups.set(layer, group);
        group.push(item);
      }
      const retry = await Promise.all(
        [...groups].map(async ([layer, items]) => {
          const results = await layer.read(
            items.map(({ read }) => ({ path: read.entry.path, hash: read.entry.hash })),
            this.signal,
          );
          return items.flatMap((item, index) => {
            const result = results[index];
            const { path } = item.read.entry;
            if (result === undefined) {
              item.read.pending.reject(new FileNotFoundError(path));
              return [];
            }
            if ('file' in result) {
              item.read.pending.resolve(result.file);
              fetched.push(result.file);
              return [];
            }
            if (FileDeletedError.is(result.error)) {
              item.read.pending.reject(new FileNotFoundError(path));
              return [];
            }
            if (FileNotFoundError.is(result.error)) {
              return [{ read: item.read, next: item.next + 1 }];
            }
            item.read.pending.reject(result.error);
            return [];
          });
        }),
      );
      wave = retry.flat();
    }
    return fetched;
  }
}

/** The key under which concurrent reads of one entry share a load; `null` for a read of the current contents. */
function keyOf(entry: LocatedRead): string | null {
  return entry.hash === null ? null : contentKey({ path: entry.path, hash: entry.hash });
}
