import type {
  FileBulkOperationResult,
  FileBulkOperationResultSuccess,
  FileDeleteOptions,
  FileDeleteResult,
  FileEntryOptions,
  FileEntryResult,
  FileExistsOptions,
  FileExistsResult,
  FileFindOptions,
  FileFindResult,
  FileOperation,
  FileReadOptions,
  FileReadResult,
  FileSearchOptions,
  FileSearchResult,
  FileWriteOptions,
  FileWriteResult,
} from '../file_system/file_operation.ts';

/**
 * File operations by path against one storage: the disk, the file store, or
 * the server over HTTP. Every operation takes the caller's lifetime, which
 * stops a statement or request in flight when the caller goes away.
 */
export interface WorkingDirectory {
  read(options: FileReadOptions, signal: AbortSignal): Promise<FileReadResult>;
  write(options: FileWriteOptions, signal: AbortSignal): Promise<FileWriteResult>;
  delete(options: FileDeleteOptions, signal: AbortSignal): Promise<FileDeleteResult>;
  entry(options: FileEntryOptions, signal: AbortSignal): Promise<FileEntryResult>;
  exists(options: FileExistsOptions, signal: AbortSignal): Promise<FileExistsResult>;
  find(options: FileFindOptions, signal: AbortSignal): Promise<FileFindResult>;
  search(options: FileSearchOptions, signal: AbortSignal): Promise<FileSearchResult>;
  bulk(
    ops: FileOperation[],
    throwOnError: true,
    signal: AbortSignal,
  ): Promise<FileBulkOperationResultSuccess[]>;
  bulk(
    ops: FileOperation[],
    throwOnError: boolean,
    signal: AbortSignal,
  ): Promise<FileBulkOperationResult[]>;
}
