import type { FileStoreClient } from '../file_store/file_store_client.ts';
import { HARD_DELETED, SOFT_DELETED } from '../file_store/file_store_deletion.ts';
import type { FileStoreUserNamespace } from '../file_store/file_store_namespace.ts';
import type { FileStoreOperation } from '../file_store/file_store_operation.ts';
import {
  VERSION_DRAFT_BASE,
  VERSION_MUTABLE,
  type FileStoreVersion,
} from '../file_store/file_store_version.ts';
import { throwBulkErrors } from '../file_system/bulk_errors.ts';
import type { FileRead } from '../file_system/file.ts';
import { isUnservedDotPath } from '../file_store/dot_path.ts';
import { StaleContentError } from '../file_system/file_errors.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import { readWithListing } from './read_current.ts';
import {
  DRAFT_FILES,
  DRAFT_WRITES,
  type DraftBases,
  type DraftFileLayer,
  type DraftPublication,
  type DraftResolution,
  type FileLayerListing,
  type FileLayerMutation,
  type FileMutationResult,
  type FileScope,
} from './file_layer.ts';
import { listingToken } from './listing_token.ts';
import { isTombstone, type TreeEntry } from './tree.ts';

export interface DraftLayerOptions {
  fileStore: FileStoreClient;
  username: string;
}

/**
 * The unpublished files of one user in a file store: the rows of the
 * `~username` namespace at the mutable version. A soft-deleted row is a
 * tombstone. The layer contains only added, changed, and deleted paths. It
 * lists them on every call and derives the token from the listing. The bases
 * of the draft are the rows of the namespace at {@link VERSION_DRAFT_BASE}.
 */
export class DraftLayer implements DraftFileLayer {
  readonly id: string;
  readonly materialized = false;
  readonly serves = DRAFT_FILES;
  readonly writes = DRAFT_WRITES;
  private readonly fileStore: FileStoreClient;
  private readonly namespace: FileStoreUserNamespace;

  constructor(options: DraftLayerOptions) {
    this.fileStore = options.fileStore;
    this.namespace = `~${options.username}`;
    this.id = `draft(${this.namespace})`;
  }

  async list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<'unchanged' | FileLayerListing> {
    signal.throwIfAborted();
    const { items } = await this.fileStore.find(
      {
        patterns: scope.patterns,
        // A draft row outside the served paths, such as an env file written before they were excluded, is never listed.
        exclude: [...scope.exclude, ...this.serves.exclude],
        namespace: this.namespace,
        version: VERSION_MUTABLE,
        deletions: SOFT_DELETED,
      },
      signal,
    );
    const entries = new Map<string, TreeEntry>();
    for (const { entry } of items) {
      // Globs cannot express the dot-path rule, so rows written before it are skipped here.
      if (isUnservedDotPath(entry.path)) {
        continue;
      }
      entries.set(
        entry.path,
        'deleted' in entry
          ? { path: entry.path, deleted: true }
          : { path: entry.path, hash: entry.hash },
      );
    }
    const tree = { entries };
    const token = listingToken(tree);
    return token === known ? 'unchanged' : { tree, token };
  }

  read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    return readWithListing(
      this,
      (entries, signal) => this.fileStore.readRevisions(this.namespace, entries, signal),
      entries,
      signal,
    );
  }

  /**
   * Writes the rows of the mutations and of their bases in one bulk call. The
   * store inserts those rows together.
   */
  async apply(mutations: readonly FileLayerMutation[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (mutations.length === 0) {
      return;
    }
    const operations = mutations.flatMap((mutation): FileStoreOperation[] => {
      if ('write' in mutation) {
        return [
          {
            write: {
              ...mutation.write,
              condition: { always: {} },
              namespace: this.namespace,
              version: VERSION_MUTABLE,
            },
          },
          ...this.recordBase(mutation.write.path, mutation.base),
        ];
      }
      return [
        this.remove(mutation.delete.path, VERSION_MUTABLE, SOFT_DELETED),
        ...this.recordBase(mutation.delete.path, mutation.base),
      ];
    });
    await this.fileStore.bulk(operations, true, signal);
  }

  async bases(signal: AbortSignal): Promise<DraftBases> {
    signal.throwIfAborted();
    const { items } = await this.fileStore.find(
      {
        patterns: this.serves.patterns,
        exclude: this.serves.exclude,
        namespace: this.namespace,
        version: VERSION_DRAFT_BASE,
        deletions: SOFT_DELETED,
      },
      signal,
    );
    return new Map(items.map(({ entry }) => [entry.path, 'deleted' in entry ? null : entry.hash]));
  }

  /** A store draft reads unchanged paths from the deployment and has no tracked revision. */
  async revision(signal: AbortSignal): Promise<null> {
    signal.throwIfAborted();
    return null;
  }

  /**
   * Removes published rows that still match the plan. For paths changed after
   * planning, keeps the current row and records the published hash as its base.
   * If the user recreated a path deleted by the revision, keeps the file and
   * records `null` as its base. Store drafts do not record `publication.revision`.
   */
  async settle(publication: DraftPublication, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const paths = [...publication.published.map((entry) => entry.path), ...publication.deleted];
    if (paths.length === 0) {
      return;
    }
    const listing = await this.list({ patterns: paths, exclude: [] }, null, signal);
    const current = listing === 'unchanged' ? new Map<string, TreeEntry>() : listing.tree.entries;
    const operations: FileStoreOperation[] = [
      ...publication.published.flatMap(({ path, hash }): FileStoreOperation[] => {
        const entry = current.get(path);
        if (entry === undefined) {
          return [this.remove(path, VERSION_DRAFT_BASE, HARD_DELETED)];
        }
        if (isTombstone(entry) || entry.hash !== hash) {
          return this.recordBase(path, hash);
        }
        return [
          this.remove(path, VERSION_MUTABLE, HARD_DELETED, { ifMatch: hash }),
          this.remove(path, VERSION_DRAFT_BASE, HARD_DELETED),
        ];
      }),
      ...publication.deleted.flatMap((path): FileStoreOperation[] => {
        const entry = current.get(path);
        if (entry !== undefined && !isTombstone(entry)) {
          return this.recordBase(path, null);
        }
        return [
          this.remove(path, VERSION_MUTABLE, HARD_DELETED),
          this.remove(path, VERSION_DRAFT_BASE, HARD_DELETED),
        ];
      }),
    ];
    const results = await this.fileStore.bulk(operations, false, signal);
    // A row written after the listing fails its `ifMatch` condition and keeps its contents.
    // Its base is still dropped, so the next publication finds no known base for the path.
    throwBulkErrors(
      results.filter((result) => !('error' in result && StaleContentError.is(result.error))),
    );
  }

  /**
   * For `theirs`, deletes the mutable row when it still matches `expected`;
   * `expected: null` allows an unconditional delete. It then removes the base.
   * For `ours`, records the new base. A row changed by another write keeps its
   * existing base when deletion fails.
   */
  async resolve(
    resolutions: readonly DraftResolution[],
    _revision: string,
    signal: AbortSignal,
  ): Promise<FileMutationResult[]> {
    signal.throwIfAborted();
    const dropped = await this.fileStore.bulk(
      resolutions.flatMap((resolution) =>
        'theirs' in resolution
          ? [
              this.remove(
                resolution.theirs.path,
                VERSION_MUTABLE,
                HARD_DELETED,
                resolution.theirs.expected === null
                  ? { always: {} }
                  : { ifMatch: resolution.theirs.expected },
              ),
            ]
          : [],
      ),
      false,
      signal,
    );
    let slot = 0;
    const results = resolutions.map((resolution): FileMutationResult => {
      if ('ours' in resolution) {
        return { success: {} };
      }
      const result = dropped[slot++]!;
      return 'error' in result ? { error: result.error } : { success: {} };
    });
    const bases = resolutions.flatMap((resolution, index): FileStoreOperation[] => {
      if ('error' in results[index]!) {
        return [];
      }
      return 'ours' in resolution
        ? this.recordBase(resolution.ours.path, resolution.ours.base)
        : [this.remove(resolution.theirs.path, VERSION_DRAFT_BASE, HARD_DELETED)];
    });
    if (bases.length > 0) {
      await this.fileStore.bulk(bases, true, signal);
    }
    return results;
  }

  /**
   * Returns the operation that records `base` as the base of `path`, or no
   * operation when `base` is `undefined`.
   */
  private recordBase(path: string, base: string | null | undefined): FileStoreOperation[] {
    if (base === undefined) {
      return [];
    }
    if (base === null) {
      return [this.remove(path, VERSION_DRAFT_BASE, SOFT_DELETED)];
    }
    return [
      { version: { path, version: VERSION_DRAFT_BASE, hash: base, namespace: this.namespace } },
    ];
  }

  private remove(
    path: string,
    version: FileStoreVersion,
    deletion: typeof SOFT_DELETED | typeof HARD_DELETED,
    condition: { always: {} } | { ifMatch: string } = { always: {} },
  ): FileStoreOperation {
    return { delete: { path, condition, namespace: this.namespace, version, deletion } };
  }
}
