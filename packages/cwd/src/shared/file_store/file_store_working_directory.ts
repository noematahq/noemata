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
import type { WorkingDirectory } from '../working_directory/working_directory.ts';
import type { FileOperationConverter } from './convert_file_ops.ts';
import { createConverter } from './convert_file_ops.ts';
import type { FileStoreClient } from './file_store_client.ts';
import type { FileStoreOperation, FileStoreVersionOperation } from './file_store_operation.ts';

interface FileStoreWorkingDirectoryOptions {
  fileStore: FileStoreClient;
}

export class FileStoreWorkingDirectory implements WorkingDirectory {
  public readonly fileStore: FileStoreClient;

  private converter: FileOperationConverter;

  constructor(options: FileStoreWorkingDirectoryOptions) {
    this.fileStore = options.fileStore;
    this.converter = createConverter();
  }

  async bulk(
    ops: FileOperation[],
    throwOnError: true,
    signal: AbortSignal,
  ): Promise<FileBulkOperationResultSuccess[]>;
  async bulk(
    ops: FileOperation[],
    throwOnError: boolean,
    signal: AbortSignal,
  ): Promise<FileBulkOperationResult[]> {
    const fsOps: Exclude<FileStoreOperation, FileStoreVersionOperation>[] = ops.map((op) => {
      const next = this.converter.options.variant(op);
      return next;
    });

    const result = await this.fileStore.bulk(fsOps, throwOnError, signal);

    return result.map((item) => {
      if ('error' in item) {
        return item;
      }

      return { success: this.converter.result.variant(item.success) };
    });
  }

  async read(options: FileReadOptions, signal: AbortSignal): Promise<FileReadResult> {
    const fsResult = await this.fileStore.read(this.converter.options.read(options), signal);

    return this.converter.result.read(fsResult);
  }

  async write(options: FileWriteOptions, signal: AbortSignal): Promise<FileWriteResult> {
    const fsResult = await this.fileStore.write(this.converter.options.write(options), signal);

    return this.converter.result.write(fsResult);
  }

  async delete(options: FileDeleteOptions, signal: AbortSignal): Promise<FileDeleteResult> {
    const fsResult = await this.fileStore.delete(this.converter.options.delete(options), signal);

    return this.converter.result.delete(fsResult);
  }

  async entry(options: FileEntryOptions, signal: AbortSignal): Promise<FileEntryResult> {
    const fsResult = await this.fileStore.entry(this.converter.options.entry(options), signal);

    return this.converter.result.entry(fsResult);
  }

  async exists(options: FileExistsOptions, signal: AbortSignal): Promise<FileExistsResult> {
    const fsResult = await this.fileStore.exists(this.converter.options.exists(options), signal);

    return this.converter.result.exists(fsResult);
  }

  async find(options: FileFindOptions, signal: AbortSignal): Promise<FileFindResult> {
    const fsResult = await this.fileStore.find(this.converter.options.find(options), signal);

    return this.converter.result.find(fsResult);
  }

  async search(options: FileSearchOptions, signal: AbortSignal): Promise<FileSearchResult> {
    const fsResult = await this.fileStore.search(this.converter.options.search(options), signal);

    return this.converter.result.search(fsResult);
  }

  async push(): Promise<void> {}
}
