import { ensureError } from '@noemata/std/error.ts';
import type { File, FileRead } from '../file_system/file.ts';
import { FileNotFoundError } from '../file_system/file_errors.ts';
import type { FileOperation } from '../file_system/file_operation.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import type { WorkingDirectory } from '../working_directory/working_directory.ts';
import type {
  ConditionCheckingFileLayer,
  ContentListingFileLayer,
  FileLayerListing,
  FileMutation,
  FileMutationResult,
  FileScope,
} from './file_layer.ts';
import { listingToken } from './listing_token.ts';
import type { TreeEntry } from './tree.ts';

export interface WorkingDirectoryLayerOptions {
  id: string;
  /** The storage: a disk root or a file store, which checks a write's condition next to the write. */
  directory: WorkingDirectory;
  /** The paths the layer lists and accepts. */
  scope: FileScope;
}

/**
 * The files of one storage under `scope`, reached through the storage's own
 * find, read, and bulk operations. The eventual file-store areas are served
 * this way: as `.shared` files on disk, or as rows of the `shared` namespace.
 * The storage checks each write's condition itself, so the layer passes the
 * conditions through.
 */
export class WorkingDirectoryLayer implements ConditionCheckingFileLayer, ContentListingFileLayer {
  readonly id: string;
  readonly serves: FileScope;
  readonly writes: FileScope;
  private readonly directory: WorkingDirectory;
  private readonly inScope: (path: string) => boolean;

  constructor(options: WorkingDirectoryLayerOptions) {
    this.id = options.id;
    this.directory = options.directory;
    this.serves = options.scope;
    this.writes = options.scope;
    this.inScope = createPathMatcher(options.scope);
  }

  async list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<'unchanged' | FileLayerListing> {
    signal.throwIfAborted();
    const { items } = await this.directory.find(
      { patterns: scope.patterns, exclude: scope.exclude },
      signal,
    );
    const entries = new Map<string, TreeEntry>();
    for (const { entry } of items) {
      if (this.inScope(entry.path)) {
        entries.set(entry.path, { path: entry.path, hash: entry.hash });
      }
    }
    const tree = { entries };
    const token = listingToken(tree);
    return token === known ? 'unchanged' : { tree, token };
  }

  /**
   * Finds the paths selected by `scope`, then reads their current contents in
   * one bulk call. `WorkingDirectory.find` returns entries without contents.
   * The returned hashes come from the bulk read, and paths deleted after the
   * find are absent.
   */
  async listFiles(scope: FileScope, signal: AbortSignal): Promise<File[]> {
    signal.throwIfAborted();
    const { items } = await this.directory.find(
      { patterns: scope.patterns, exclude: scope.exclude },
      signal,
    );
    const paths = items.map(({ entry }) => entry.path).filter((path) => this.inScope(path));
    if (paths.length === 0) {
      return [];
    }
    const results = await this.directory.bulk(
      paths.map((path) => ({ read: { path } })),
      false,
      signal,
    );
    return results.flatMap((result): File[] => {
      if ('error' in result) {
        if (FileNotFoundError.is(result.error)) {
          return [];
        }
        throw ensureError(result.error);
      }
      return 'read' in result.success ? [result.success.read] : [];
    });
  }

  async read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    signal.throwIfAborted();
    const results = await this.directory.bulk(
      entries.map((entry) => ({ read: { path: entry.path } })),
      false,
      signal,
    );
    return entries.map((entry, index): RevisionReadResult => {
      const result = results[index]!;
      if ('error' in result) {
        return { error: ensureError(result.error) };
      }
      if (
        !('read' in result.success) ||
        (entry.hash !== null && result.success.read.hash !== entry.hash)
      ) {
        return { error: new FileNotFoundError(`${entry.path} (${entry.hash})`) };
      }
      return { file: result.success.read };
    });
  }

  async mutate(
    mutations: readonly FileMutation[],
    signal: AbortSignal,
  ): Promise<FileMutationResult[]> {
    signal.throwIfAborted();
    const results = await this.directory.bulk(
      mutations.map((mutation): FileOperation => mutation),
      false,
      signal,
    );
    return results.map((result) =>
      'error' in result ? { error: ensureError(result.error) } : { success: {} },
    );
  }
}
