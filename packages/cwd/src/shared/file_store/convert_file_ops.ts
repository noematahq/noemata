import type { Keys } from '@noemata/std-types/keys.ts';
import type { ExtractVariant } from '@noemata/std/variant.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type {
  FileDeleteOptions,
  FileDeleteResult,
  FileEntryOptions,
  FileEntryResult,
  FileExistsOptions,
  FileExistsResult,
  FileFindOptions,
  FileFindResult,
  FileFindResultItem,
  FileOperation,
  FileOperationResult,
  FileReadOptions,
  FileReadResult,
  FileSearchOptions,
  FileSearchResult,
  FileSearchResultItem,
  FileWriteOptions,
  FileWriteResult,
} from '../file_system/file_operation.ts';
import type {
  FileStoreDeleteOptions,
  FileStoreDeleteResult,
  FileStoreEntryOptions,
  FileStoreEntryResult,
  FileStoreExistsOptions,
  FileStoreExistsResult,
  FileStoreFindOptions,
  FileStoreFindResult,
  FileStoreOperationOf,
  FileStoreOperationResult,
  FileStoreReadOptions,
  FileStoreReadResult,
  FileStoreSearchOptions,
  FileStoreSearchResult,
  FileStoreVersionResult,
  FileStoreWriteOptions,
  FileStoreWriteResult,
} from './file_store_operation.ts';
import { NOT_DELETED, SOFT_DELETED } from './file_store_deletion.ts';
import { VERSION_MUTABLE } from './file_store_version.ts';
import type { FileStoreNamespaceFilter } from './file_store_namespace.ts';
import { REPO_NAMESPACE, SHARED_NAMESPACE } from './file_store_namespace.ts';
import { isSharedPath } from './shared_path.ts';

/**
 * Converts working directory operations to file store operations,
 * and file store results back to working directory results. Reads overlay
 * the working layer over repository history. Writes and deletes go to the
 * working layer, with soft deletes.
 */
export interface FileOperationConverter {
  options: {
    variant<T extends FileOperation>(from: T): FileStoreOperationOf<T>;
    read(from: FileReadOptions): FileStoreReadOptions;
    write(from: FileWriteOptions): FileStoreWriteOptions;
    delete(from: FileDeleteOptions): FileStoreDeleteOptions;
    entry(from: FileEntryOptions): FileStoreEntryOptions;
    exists(from: FileExistsOptions): FileStoreExistsOptions;
    find(from: FileFindOptions): FileStoreFindOptions;
    search(from: FileSearchOptions): FileStoreSearchOptions;
  };
  result: {
    variant<T extends Exclude<FileStoreOperationResult, { version: FileStoreVersionResult }>>(
      from: T,
    ): ExtractVariant<FileOperationResult, Keys<T>>;
    read(from: FileStoreReadResult): FileReadResult;
    write(from: FileStoreWriteResult): FileWriteResult;
    delete(from: FileStoreDeleteResult): FileDeleteResult;
    entry(from: FileStoreEntryResult): FileEntryResult;
    exists(from: FileStoreExistsResult): FileExistsResult;
    find(from: FileStoreFindResult): FileFindResult;
    search(from: FileStoreSearchResult): FileSearchResult;
  };
}

export function createConverter(): FileOperationConverter {
  /**
   * Read-side filters overlay the working layer (mutable) over repository
   * history. Earlier entries outrank later ones.
   */
  const readNamespace: FileStoreNamespaceFilter = [SHARED_NAMESPACE, REPO_NAMESPACE];

  /**
   * Per-path routing: `.shared` paths read and write to the `shared` namespace;
   * other paths use the working layer.
   */
  const readNamespaceFor = (path: string): FileStoreNamespaceFilter =>
    isSharedPath(path) ? SHARED_NAMESPACE : readNamespace;

  const converter: FileOperationConverter = {
    options: {
      variant<T extends FileOperation>(from: T): FileStoreOperationOf<T> {
        const { type, value } = fromExternalVariant(from);
        return {
          [type]: converter.options[type](value as any),
        } as unknown as FileStoreOperationOf<T>;
      },
      read(from: FileReadOptions): FileStoreReadOptions {
        return {
          path: from.path,
          version: VERSION_MUTABLE,
          namespace: readNamespaceFor(from.path),
        };
      },
      write(from: FileWriteOptions): FileStoreWriteOptions {
        return {
          hash: from.hash,
          path: from.path,
          version: VERSION_MUTABLE,
          namespace: SHARED_NAMESPACE,
          condition: from.condition,
          contents: from.contents,
        };
      },
      delete(from: FileDeleteOptions): FileStoreDeleteOptions {
        return {
          condition: from.condition,
          namespace: SHARED_NAMESPACE,
          path: from.path,
          deletion: SOFT_DELETED,
          version: VERSION_MUTABLE,
        };
      },
      entry(from: FileEntryOptions): FileStoreEntryOptions {
        return {
          namespace: readNamespaceFor(from.path),
          path: from.path,
          version: VERSION_MUTABLE,
        };
      },
      exists(from: FileExistsOptions): FileStoreExistsOptions {
        return {
          namespace: readNamespaceFor(from.path),
          path: from.path,
          version: VERSION_MUTABLE,
        };
      },
      find(from: FileFindOptions): FileStoreFindOptions {
        return {
          namespace: readNamespace,
          patterns: from.patterns,
          exclude: from.exclude,
          version: VERSION_MUTABLE,
          deletions: NOT_DELETED,
        };
      },
      search(from: FileSearchOptions): FileStoreSearchOptions {
        return {
          match: from.match,
          namespace: readNamespace,
          version: VERSION_MUTABLE,
        };
      },
    },
    result: {
      variant<T extends Exclude<FileStoreOperationResult, { version: FileStoreVersionResult }>>(
        from: T,
      ): ExtractVariant<FileOperationResult, Keys<T>> {
        const { type, value } = fromExternalVariant(from);
        return { [type]: converter.result[type](value as any) } as ExtractVariant<
          FileOperationResult,
          Keys<T>
        >;
      },
      read(from: FileStoreReadResult): FileReadResult {
        return {
          contents: from.contents,
          hash: from.hash,
          path: from.path,
        };
      },
      write(from: FileStoreWriteResult): FileWriteResult {
        return {
          hash: from.hash,
          path: from.path,
        };
      },
      delete(from: FileStoreDeleteResult): FileDeleteResult {
        return {
          deleted: from.deleted,
          path: from.path,
        };
      },
      entry(from: FileStoreEntryResult): FileEntryResult {
        return {
          path: from.path,
          hash: from.hash,
        };
      },
      exists(from: FileStoreExistsResult): FileExistsResult {
        return {
          exists: from.exists,
          path: from.path,
        };
      },
      find(from: FileStoreFindResult): FileFindResult {
        return {
          items: from.items.map((item): FileFindResultItem => ({
            entry: { hash: item.entry.hash, path: item.entry.path },
          })),
        };
      },
      search(from: FileStoreSearchResult): FileSearchResult {
        return {
          items: from.items.map((item): FileSearchResultItem => ({
            entry: { hash: item.entry.hash, path: item.entry.path },
          })),
        };
      },
    },
  };

  return converter;
}
