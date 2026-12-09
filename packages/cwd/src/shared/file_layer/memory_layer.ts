import type { Procedure } from '@noemata/std-types/procedure.ts';
import type { File, FileRead } from '../file_system/file.ts';
import { FileDeletedError, FileNotFoundError } from '../file_system/file_errors.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import {
  DRAFT_FILES,
  DRAFT_WRITES,
  type FileLayerListing,
  type FileLayerMutation,
  type FileScope,
  type WatchableFileLayer,
  type WritableFileLayer,
} from './file_layer.ts';
import type { FileTombstone, TreeEntry } from './tree.ts';

export interface MemoryLayerOptions {
  id: string;
  files: readonly File[];
  /**
   * The paths the layer holds and accepts. Without it, the layer serves
   * {@link DRAFT_FILES} and accepts {@link DRAFT_WRITES}, as a draft does.
   */
  scope?: FileScope;
}

/** Files held in process memory: injected definitions, test fixtures, and unsaved editor buffers. */
export class MemoryLayer implements WritableFileLayer, WatchableFileLayer {
  readonly id: string;
  readonly serves: FileScope;
  readonly writes: FileScope;
  private readonly files = new Map<string, File | FileTombstone>();
  private readonly listeners = new Set<Procedure<[], void>>();
  private generation = 0;

  constructor(options: MemoryLayerOptions) {
    this.id = options.id;
    this.serves = options.scope ?? DRAFT_FILES;
    this.writes = options.scope ?? DRAFT_WRITES;
    for (const file of options.files) {
      this.files.set(file.path, file);
    }
  }

  async list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<'unchanged' | FileLayerListing> {
    signal.throwIfAborted();
    const token = String(this.generation);
    if (token === known) {
      return 'unchanged';
    }
    const matches = createPathMatcher(scope);
    const entries = new Map<string, TreeEntry>();
    for (const file of this.files.values()) {
      if (matches(file.path)) {
        entries.set(file.path, 'deleted' in file ? file : { path: file.path, hash: file.hash });
      }
    }
    return { tree: { entries }, token };
  }

  async read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    signal.throwIfAborted();
    return entries.map((entry) => {
      const file = this.files.get(entry.path);
      if (file !== undefined && 'deleted' in file) {
        return { error: new FileDeletedError(entry.path) };
      }
      if (file === undefined || (entry.hash !== null && file.hash !== entry.hash)) {
        return { error: new FileNotFoundError(`${entry.path} (${entry.hash})`) };
      }
      return { file };
    });
  }

  async apply(mutations: readonly FileLayerMutation[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (mutations.length === 0) {
      return;
    }
    for (const mutation of mutations) {
      if ('write' in mutation) {
        this.files.set(mutation.write.path, mutation.write);
      } else {
        this.files.set(mutation.delete.path, { path: mutation.delete.path, deleted: true });
      }
    }
    this.generation += 1;
    this.listeners.forEach((listener) => listener());
  }

  /** Removes the file or tombstone at each path, so the layers below decide those paths again. */
  discard(paths: readonly string[]): void {
    const removed = paths.filter((path) => this.files.delete(path));
    if (removed.length === 0) {
      return;
    }
    this.generation += 1;
    this.listeners.forEach((listener) => listener());
  }

  watch(listener: Procedure<[], void>): Procedure<[], void> {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
