import type { FileMutation } from '@noemata/cwd/file_layer';
import {
  FileNotFoundError,
  throwBulkErrors,
  type FileBulkOperationResult,
  type FileExistsOptions,
  type FileExistsResult,
  type FileFindOptions,
  type FileFindResult,
  type FileOperation,
  type FileReadOptions,
  type FileReadResult,
  type FileWriteOptions,
  type FileWriteResult,
} from '@noemata/cwd/file_system';
import type { FileChange } from '@noemata/cwd/file_tree';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { ensureError } from '@noemata/std/error.ts';
import { UnsupportedEditorOperationError } from './editor_working_directory_errors.ts';

/**
 * The working directory as the browser's editing surfaces use it: the file
 * editor, the notebooks, and the agent tools. A read or existence test takes
 * the current contents of the path from the server, whether or not the
 * working directory lists the path, so an editor opens any workspace file and
 * sees what the server holds now. `find` lists the paths the working directory
 * lists. Writes go to the draft layer, where the server checks their
 * conditions.
 */
export interface EditorWorkingDirectory {
  /** Calls `listener` with the changed paths that `scope` selects. Returns the unsubscribe function. */
  subscribe(
    scope: { patterns?: string[]; exclude?: string[] },
    listener: (changes: readonly FileChange[]) => void,
  ): () => void;
  find(options: FileFindOptions): Promise<FileFindResult>;
  read(options: FileReadOptions): Promise<FileReadResult>;
  write(options: FileWriteOptions): Promise<FileWriteResult>;
  exists(options: FileExistsOptions): Promise<FileExistsResult>;
  /** Reads, writes, and deletes, each reported on its own. */
  bulk(ops: FileOperation[], throwOnError: boolean): Promise<FileBulkOperationResult[]>;
}

export function createEditorWorkingDirectory(
  directory: LayeredWorkingDirectory,
  signal: AbortSignal,
): EditorWorkingDirectory {
  const scopeOf = (scope: { patterns?: string[]; exclude?: string[] }) => ({
    patterns: scope.patterns ?? ['**/*'],
    exclude: scope.exclude ?? [],
  });
  const read: EditorWorkingDirectory['read'] = async ({ path }) => {
    const [file] = await directory.contents.read([{ path, hash: null }], signal);
    return file!;
  };
  const mutate = (mutations: FileMutation[]) => directory.mutate(mutations, signal);
  return {
    subscribe: (scope, listener) =>
      directory.select(scopeOf(scope)).subscribe((update) => listener(update.changes)),
    find: async (options) => {
      await directory.refresh(signal);
      return {
        items: directory
          .select(scopeOf(options))
          .entries()
          .map((entry) => ({ entry: { path: entry.path, hash: entry.hash } })),
      };
    },
    read,
    exists: async ({ path }) => {
      try {
        await read({ path });
        return { path, exists: true };
      } catch (error) {
        if (FileNotFoundError.is(error)) {
          return { path, exists: false };
        }
        throw error;
      }
    },
    write: async (options) => {
      const [result] = await mutate([{ write: options }]);
      if (result !== undefined && 'error' in result) {
        throw result.error;
      }
      return { path: options.path, hash: options.hash };
    },
    bulk: async (ops, throwOnError) => {
      const mutated = ops.flatMap((op, index): { index: number; mutation: FileMutation }[] =>
        'write' in op
          ? [{ index, mutation: { write: op.write } }]
          : 'delete' in op
            ? [{ index, mutation: { delete: op.delete } }]
            : [],
      );
      const outcomes = await mutate(mutated.map(({ mutation }) => mutation));
      const outcomeOf = new Map(mutated.map(({ index }, slot) => [index, outcomes[slot]!]));
      const results = await Promise.all(
        ops.map(async (op, index): Promise<FileBulkOperationResult> => {
          const outcome = outcomeOf.get(index);
          if (outcome !== undefined && 'error' in outcome) {
            return { error: outcome.error };
          }
          if ('write' in op) {
            return { success: { write: { path: op.write.path, hash: op.write.hash } } };
          }
          if ('delete' in op) {
            return { success: { delete: { path: op.delete.path, deleted: true } } };
          }
          if ('read' in op) {
            try {
              return { success: { read: await read(op.read) } };
            } catch (error) {
              return { error: ensureError(error) };
            }
          }
          return { error: new UnsupportedEditorOperationError(Object.keys(op)[0] ?? '') };
        }),
      );
      if (throwOnError) {
        throwBulkErrors(results);
      }
      return results;
    },
  };
}
