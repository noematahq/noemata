import type { ValuesType } from 'utility-types';
import type { Keys } from '@noemata/std-types/keys.ts';
import type { ExtractVariant } from '@noemata/std/variant.ts';
import type {
  ConditionAlways,
  ConditionIfMatch,
  FileDeleteOptions,
  FileDeleteResult,
  FileEntryOptions,
  FileEntryResult,
  FileExistsOptions,
  FileExistsResult,
  FileFindOptions,
  FileOperation,
  FileReadOptions,
  FileSearchOptions,
  FileWriteOptions,
} from '../file_system/file_operation.ts';
import type {
  FileStoreDeletionHard,
  FileStoreDeletionNone,
  FileStoreDeletionSoft,
} from './file_store_deletion.ts';
import type { FileStoreVersion, FileStoreVersionFilter } from './file_store_version.ts';
import type { FileStoreEntry, FileStoreEntrySoftDeleted } from './file_store_entry.ts';
import type { FileStoreNamespace, FileStoreNamespaceFilter } from './file_store_namespace.ts';
import type { FileStoreFile } from './file_store_file.ts';

export interface FileStoreWriteOptions extends FileWriteOptions {
  version: FileStoreVersion;
  namespace: FileStoreNamespace;
}

export type FileStoreWriteResult = FileStoreEntry;

export interface FileStoreReadOptions extends FileReadOptions {
  version: FileStoreVersionFilter;
  namespace: FileStoreNamespaceFilter;
}

export type FileStoreReadResult = FileStoreFile;

export interface FileStoreDeleteOptions extends FileDeleteOptions {
  condition: ConditionIfMatch | ConditionAlways;
  namespace: FileStoreNamespace;
  deletion: FileStoreDeletionSoft | FileStoreDeletionHard;
  /** The version whose row the delete replaces with a tombstone. */
  version: FileStoreVersion;
}

export type FileStoreDeleteResult = FileDeleteResult;

export interface FileStoreEntryOptions extends FileEntryOptions {
  version: FileStoreVersionFilter;
  namespace: FileStoreNamespaceFilter;
}

export interface FileStoreEntryResult extends FileEntryResult {
  version: FileStoreVersion;
  namespace: FileStoreNamespace;
}

export interface FileStoreExistsOptions extends FileExistsOptions {
  version: FileStoreVersionFilter;
  namespace: FileStoreNamespaceFilter;
}

export interface FileStoreExistsResult extends FileExistsResult {}

export interface FileStoreFindOptions extends FileFindOptions {
  version: FileStoreVersionFilter;
  namespace: FileStoreNamespaceFilter;
  deletions: FileStoreDeletionNone | FileStoreDeletionSoft;
}

interface FileStoreFindResultItem {
  entry: FileStoreEntry;
}

interface FileStoreFindResultItemSoftDeleted {
  entry: FileStoreEntrySoftDeleted;
}

export interface FileStoreFindResult {
  items: FileStoreFindResultItem[];
}

export interface FileStoreFindResultWithSoftDeletions {
  items: Array<FileStoreFindResultItem | FileStoreFindResultItemSoftDeleted>;
}

export interface FileStoreSearchOptions extends FileSearchOptions {
  version: FileStoreVersionFilter;
  namespace: FileStoreNamespaceFilter;
}

interface FileStoreSearchResultItem {
  entry: FileStoreEntry;
}

export interface FileStoreSearchResult {
  items: FileStoreSearchResultItem[];
}

export interface FileStoreVersionOptions {
  path: string;
  version: FileStoreVersion;
  hash: string;
  namespace: FileStoreNamespace;
}

export type FileStoreVersionResult = FileStoreEntry;

export type FileStoreVersionOperation = { version: FileStoreVersionOptions };

export type FileStoreOperation =
  | { write: FileStoreWriteOptions }
  | { read: FileStoreReadOptions }
  | { delete: FileStoreDeleteOptions }
  | { entry: FileStoreEntryOptions }
  | { exists: FileStoreExistsOptions }
  | { find: FileStoreFindOptions }
  | { search: FileStoreSearchOptions }
  | FileStoreVersionOperation;

export type FileStoreOperationResult =
  | { write: FileStoreWriteResult }
  | { read: FileStoreReadResult }
  | { find: FileStoreFindResult | FileStoreFindResultWithSoftDeletions }
  | { delete: FileStoreDeleteResult }
  | { entry: FileStoreEntryResult }
  | { exists: FileStoreExistsResult }
  | { search: FileStoreSearchResult }
  | { version: FileStoreVersionResult };

export type FileStoreBulkOptions = FileStoreOperation[];

export type FileStoreOperationOf<T extends FileOperation> = ExtractVariant<
  FileStoreOperation,
  Keys<T>
>;

/**
 * Resolves the result type for a single operation. Most variants are a
 * direct lookup via `ExtractVariant`, but `find` is conditional on the
 * input's `deletions` flag — `FileStoreDeletionSoft` widens the items to
 * include soft-deleted entries, otherwise the live-only shape is returned.
 */
export type FileStoreOperationResultOf<T extends FileStoreOperation> = T extends {
  find: { deletions: FileStoreDeletionSoft };
}
  ? { find: FileStoreFindResultWithSoftDeletions }
  : T extends { find: FileStoreFindOptions }
    ? { find: FileStoreFindResult }
    : ExtractVariant<FileStoreOperationResult, Keys<T>>;

type FileStoreBulkOperationResultOf<T extends FileStoreBulkOptions> =
  { error: Error } | { success: FileStoreOperationResultOf<ValuesType<T>> };

export type FileStoreBulkResultOf<T extends FileStoreBulkOptions> =
  FileStoreBulkOperationResultOf<T>[];
