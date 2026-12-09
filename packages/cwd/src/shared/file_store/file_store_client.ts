import type { FileEntry } from '../file_system/file.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import type { FileStoreDeletionSoft } from './file_store_deletion.ts';
import type { FileStoreNamespace } from './file_store_namespace.ts';
import type {
  FileStoreBulkOptions,
  FileStoreBulkResultOf,
  FileStoreDeleteOptions,
  FileStoreDeleteResult,
  FileStoreEntryOptions,
  FileStoreEntryResult,
  FileStoreExistsOptions,
  FileStoreExistsResult,
  FileStoreFindOptions,
  FileStoreFindResult,
  FileStoreFindResultWithSoftDeletions,
  FileStoreOperation,
  FileStoreOperationResultOf,
  FileStoreReadOptions,
  FileStoreReadResult,
  FileStoreSearchOptions,
  FileStoreSearchResult,
  FileStoreVersionOptions,
  FileStoreVersionResult,
  FileStoreWriteOptions,
  FileStoreWriteResult,
} from './file_store_operation.ts';

/**
 * Stateless storage protocol for namespaced, versioned files. Every operation
 * takes the caller's lifetime and forwards it to the statements it issues.
 */
export interface FileStoreClient {
  /**
   * Reads exact contents after caller-scoped metadata resolution. It does not
   * resolve current paths. An entry is read only when a version row in
   * `namespace` has the entry's path and hash. Otherwise the entry is not
   * found.
   */
  readRevisions(
    namespace: FileStoreNamespace,
    entries: readonly FileEntry[],
    signal: AbortSignal,
  ): Promise<RevisionReadResult[]>;
  read(options: FileStoreReadOptions, signal: AbortSignal): Promise<FileStoreReadResult>;
  find(
    options: FileStoreFindOptions & { deletions: FileStoreDeletionSoft },
    signal: AbortSignal,
  ): Promise<FileStoreFindResultWithSoftDeletions>;
  find(options: FileStoreFindOptions, signal: AbortSignal): Promise<FileStoreFindResult>;
  write(options: FileStoreWriteOptions, signal: AbortSignal): Promise<FileStoreWriteResult>;
  delete(options: FileStoreDeleteOptions, signal: AbortSignal): Promise<FileStoreDeleteResult>;
  entry(options: FileStoreEntryOptions, signal: AbortSignal): Promise<FileStoreEntryResult>;
  exists(options: FileStoreExistsOptions, signal: AbortSignal): Promise<FileStoreExistsResult>;
  search(options: FileStoreSearchOptions, signal: AbortSignal): Promise<FileStoreSearchResult>;
  version(options: FileStoreVersionOptions, signal: AbortSignal): Promise<FileStoreVersionResult>;
  bulk<T extends FileStoreBulkOptions>(
    options: T,
    throwOnError: true,
    signal: AbortSignal,
  ): Promise<{
    [K in keyof T]: T[K] extends FileStoreOperation
      ? { success: FileStoreOperationResultOf<T[K]> }
      : never;
  }>;
  bulk<T extends FileStoreBulkOptions>(
    options: T,
    throwOnError: boolean,
    signal: AbortSignal,
  ): Promise<FileStoreBulkResultOf<T>>;
}
