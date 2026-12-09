import type {
  FileStoreDeleteOptions,
  FileStoreEntryOptions,
  FileStoreExistsOptions,
  FileStoreFindOptions,
  FileStoreOperationResult,
  FileStoreReadOptions,
  FileStoreSearchOptions,
  FileStoreVersionOptions,
  FileStoreWriteOptions,
} from '@noemata/cwd/file_store';
import type { FileVersionRow } from './file_store_tables.ts';
import type { ReadBlob } from './read_blob.ts';

/**
 * Bulk pipeline state types.
 *
 * Slots enter as `Initial*Slot` (just `{ index, op }`). Phases produce new
 * arrays whose types reflect the data accumulated so far — e.g. after
 * `fetchVersions`, write/delete/entry/exists slots gain a `versionRow`. After
 * `validatePreflight`, writes/deletes are either preflighted (condition
 * passed) or `ErroredSlot`. Final assembly merges per-kind output arrays back
 * into one ordered list.
 */
export interface InitialReadSlot {
  index: number;
  op: FileStoreReadOptions;
}

export interface InitialWriteSlot {
  index: number;
  op: FileStoreWriteOptions;
}

export interface InitialDeleteSlot {
  index: number;
  op: FileStoreDeleteOptions;
}

export interface InitialEntrySlot {
  index: number;
  op: FileStoreEntryOptions;
}

export interface InitialExistsSlot {
  index: number;
  op: FileStoreExistsOptions;
}

export interface InitialVersionSlot {
  index: number;
  op: FileStoreVersionOptions;
}

export interface InitialFindSlot {
  index: number;
  op: FileStoreFindOptions;
}

export interface InitialSearchSlot {
  index: number;
  op: FileStoreSearchOptions;
}

export interface ErroredSlot {
  index: number;
  error: Error;
}

export interface WriteSlotWithVersion extends InitialWriteSlot {
  versionRow: FileVersionRow | null;
}
export interface DeleteSlotWithVersion extends InitialDeleteSlot {
  versionRow: FileVersionRow | null;
}
export interface EntrySlotWithVersion extends InitialEntrySlot {
  versionRow: FileVersionRow | null;
}
export interface ExistsSlotWithVersion extends InitialExistsSlot {
  versionRow: FileVersionRow | null;
}

export interface ReadSlotWithVersionAndBlob extends InitialReadSlot {
  versionRow: FileVersionRow | null;
  blob: ReadBlob | null;
}

interface ResolvedSlotBase<
  TResult extends { success: FileStoreOperationResult } | { error: Error },
> {
  index: number;
  result: TResult;
}

export type ResolvedSlot = ResolvedSlotBase<
  { success: FileStoreOperationResult } | { error: Error }
>;
export type ResolvedSlotSuccess = ResolvedSlotBase<{ success: FileStoreOperationResult }>;
