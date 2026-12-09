import type { Keys } from '@noemata/std-types/keys.ts';
import type { ExtractVariant } from '@noemata/std/variant.ts';
import type { File, FileEntry } from './file.ts';
import type { FileContents } from './file_contents.ts';

export interface ConditionIfMatch {
  ifMatch: string;
}

export interface ConditionAlways {
  always: {};
}

/**
 * Create-only: the write succeeds only when no live file exists at the path.
 * The conflict error carries `expected: null`. Backends serialize the race
 * window as well as they can — exclusive create on disk, preflight (plus a
 * `Coordinator` claim where one is configured) on the store.
 */
interface ConditionIfAbsent {
  ifAbsent: {};
}

export type Condition = ConditionIfMatch | ConditionAlways | ConditionIfAbsent;

export interface FileWriteOptions {
  path: string;
  contents: FileContents;
  condition: Condition;
  hash: string;
}

export type FileWriteResult = FileEntry;

export interface FileDeleteOptions {
  path: string;
  condition: ConditionIfMatch | ConditionAlways;
}

export interface FileDeleteResult {
  path: string;
  deleted: boolean;
}

export interface FileReadOptions {
  path: string;
  /** Authorized revision acceptable from a content cache. Omit to read current contents; a miss may return a newer hash. */
  hash?: string;
}

export type FileReadResult = File;

export interface FileEntryOptions {
  path: string;
}

export type FileEntryResult = FileEntry;

export interface FileExistsOptions {
  path: string;
}

export interface FileExistsResult {
  path: string;
  exists: boolean;
}

export interface FileFindOptions {
  patterns?: string[];
  exclude?: string[];
}

export interface FileFindResultItem {
  entry: FileEntry;
}

export interface FileFindResult {
  items: FileFindResultItem[];
}

export interface FileSearchOptions {
  match: string;
}

export interface FileSearchResultItem {
  entry: FileEntry;
}

export interface FileSearchResult {
  items: FileSearchResultItem[];
}

export type FileOperation =
  | {
      write: FileWriteOptions;
    }
  | {
      delete: FileDeleteOptions;
    }
  | {
      read: FileReadOptions;
    }
  | {
      find: FileFindOptions;
    }
  | {
      entry: FileEntryOptions;
    }
  | { exists: FileExistsOptions }
  | { search: FileSearchOptions };

export type FileOperationResult =
  | {
      write: FileWriteResult;
    }
  | {
      delete: FileDeleteResult;
    }
  | {
      read: FileReadResult;
    }
  | {
      find: FileFindResult;
    }
  | {
      entry: FileEntryResult;
    }
  | {
      exists: FileExistsResult;
    }
  | { search: FileSearchResult };

type FileOperationResultOf<T extends FileOperation> = ExtractVariant<FileOperationResult, Keys<T>>;

type BulkOperationResultSuccessOf<T extends FileOperation> = {
  success: FileOperationResultOf<T>;
};

type BulkOperationResultOf<T extends FileOperation> =
  | {
      error: Error;
    }
  | {
      success: FileOperationResultOf<T>;
    };

export type FileBulkOperationResult = BulkOperationResultOf<FileOperation>;
export type FileBulkOperationResultSuccess = BulkOperationResultSuccessOf<FileOperation>;
