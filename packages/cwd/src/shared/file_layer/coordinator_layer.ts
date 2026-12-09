import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { CoordinatorPartialWriteError } from '@noemata/std/coordination/coordination_errors.ts';
import { ensureError } from '@noemata/std/error.ts';
import type { File, FileRead } from '../file_system/file.ts';
import { textContents } from '../file_system/file_contents.ts';
import { FileNotFoundError, StaleContentError } from '../file_system/file_errors.ts';
import { hashFileContents } from '../file_system/file_hash.ts';
import { createPathMatcher, patternEnumerationRoot } from '../file_system/path_pattern.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import {
  AtomicAreaDeleteError,
  AtomicAreaFileTooLargeError,
  UnconditionalAtomicWriteError,
} from './coordinator_layer_errors.ts';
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

/**
 * A KeeperMap coordinator value is one Keeper node and one compare-and-swap batch
 * is one Keeper request, which Keeper caps at 1 MiB by default.
 */
export const ATOMIC_AREA_MAX_BYTES = 64 * 1024;

const encoder = new TextEncoder();

export interface CoordinatorLayerOptions {
  id: string;
  coordinator: Coordinator;
  /** The paths of the atomic area; the layer accepts and lists these only. */
  scope: FileScope;
}

/**
 * The files of one atomic area, held as coordinator values keyed by path. A
 * write is compare-and-swap on the hash of the stored value, so every write
 * carries `ifMatch` or `ifAbsent`, and a value is never deleted.
 */
export class CoordinatorLayer implements ConditionCheckingFileLayer, ContentListingFileLayer {
  readonly id: string;
  readonly serves: FileScope;
  readonly writes: FileScope;
  private readonly coordinator: Coordinator;
  private readonly inArea: (path: string) => boolean;

  constructor(options: CoordinatorLayerOptions) {
    this.id = options.id;
    this.coordinator = options.coordinator;
    this.serves = options.scope;
    this.writes = options.scope;
    this.inArea = createPathMatcher(options.scope);
  }

  async list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<'unchanged' | FileLayerListing> {
    const entries = new Map<string, TreeEntry>();
    for (const { path, hash } of await this.listFiles(scope, signal)) {
      entries.set(path, { path, hash });
    }
    const tree = { entries };
    const token = listingToken(tree);
    return token === known ? 'unchanged' : { tree, token };
  }

  /** Makes one `listValues` call under the enumeration root of `scope`. */
  async listFiles(scope: FileScope, signal: AbortSignal): Promise<File[]> {
    signal.throwIfAborted();
    const matches = createPathMatcher(scope);
    const root = patternEnumerationRoot(scope);
    const values = await this.coordinator.listValues(root === '' ? '' : `${root}/`, signal);
    return [...values]
      .filter(([path]) => this.inArea(path) && matches(path))
      .map(([path, value]) => fileOf(path, value));
  }

  async read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    signal.throwIfAborted();
    const values = await this.coordinator.readValues(
      entries.map((entry) => entry.path),
      signal,
    );
    return entries.map((entry) => {
      const value = values.get(entry.path);
      const file = value === undefined ? null : fileOf(entry.path, value);
      return file === null || (entry.hash !== null && file.hash !== entry.hash)
        ? { error: new FileNotFoundError(`${entry.path} (${entry.hash})`) }
        : { file };
    });
  }

  async mutate(
    mutations: readonly FileMutation[],
    signal: AbortSignal,
  ): Promise<FileMutationResult[]> {
    signal.throwIfAborted();
    const results: (FileMutationResult | null)[] = mutations.map((mutation) => {
      const error = reject(mutation);
      return error === null ? null : { error };
    });
    const pending = mutations.flatMap((mutation, index) =>
      results[index] === null && 'write' in mutation ? [{ index, write: mutation.write }] : [],
    );
    if (pending.length > 0) {
      const writes = pending.map(({ write }) => ({
        key: write.path,
        expectedHash: 'ifMatch' in write.condition ? write.condition.ifMatch : null,
        value: textContents(write.contents),
      }));
      const landed = await this.coordinator.compareAndSwap(writes, signal).catch((error) => {
        if (!CoordinatorPartialWriteError.is(error)) {
          throw error;
        }
        return error;
      });
      if (CoordinatorPartialWriteError.is(landed)) {
        // The writes that are not confirmed failed for the reason the coordinator gives.
        const failure = ensureError(landed.cause);
        pending.forEach(({ index }, slot) => {
          results[index] = landed.landed.has(writes[slot]!.key)
            ? { success: {} }
            : { error: failure };
        });
        return results.map((result) => result ?? { success: {} });
      }
      const lost = writes.filter((write) => !landed.has(write.key)).map((write) => write.key);
      const current =
        lost.length === 0
          ? new Map<string, string>()
          : await this.coordinator.readValues(lost, signal);
      pending.forEach(({ index }, slot) => {
        const write = writes[slot]!;
        const value = current.get(write.key);
        results[index] = landed.has(write.key)
          ? { success: {} }
          : {
              error: new StaleContentError(
                write.key,
                write.expectedHash,
                value === undefined ? null : hashFileContents({ string: value }),
              ),
            };
      });
    }
    return results.map((result) => result ?? { success: {} });
  }
}

/** The error a mutation earns before it reaches the coordinator, or `null` when it may go through. */
function reject(mutation: FileMutation): Error | null {
  if ('delete' in mutation) {
    return new AtomicAreaDeleteError(mutation.delete.path);
  }
  const { path, contents, condition } = mutation.write;
  if ('always' in condition) {
    return new UnconditionalAtomicWriteError(path);
  }
  const bytes = encoder.encode(textContents(contents)).byteLength;
  if (bytes > ATOMIC_AREA_MAX_BYTES) {
    return new AtomicAreaFileTooLargeError(path, bytes, ATOMIC_AREA_MAX_BYTES);
  }
  return null;
}

function fileOf(path: string, value: string): File {
  const contents = { string: value };
  return { path, contents, hash: hashFileContents(contents) };
}
