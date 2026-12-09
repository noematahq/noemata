import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type {
  StorageTableBase,
  StorageTableClientBase,
  StorageTableColumnMap,
  StorageTableDocumentOf,
} from './table_base.ts';

export interface UniqueKeyStorageTable<
  TColumns extends StorageTableColumnMap = StorageTableColumnMap,
  TKeys extends Array<keyof TColumns & string> = string[],
> extends StorageTableBase<TColumns> {
  keys: TKeys;
}

/**
 * Recursively maps key names to their column value types.
 */
type MapKeysToValues<TKeys extends readonly string[], TTable extends UniqueKeyStorageTable> = Pick<
  StorageTableDocumentOf<TTable>,
  TKeys[number]
>;

/**
 * Extracts the key value types for the unique key table as a tuple.
 * Maps each key name to its corresponding column value type.
 */
type UniqueKeyValuesOf<TTable extends UniqueKeyStorageTable> = MapKeysToValues<
  TTable['keys'],
  TTable
>;

interface UniqueKeyStorageTableHasResult {
  found: boolean;
}

interface UniqueKeyStorageTableGetResult<TDocument extends Record<string, unknown>> {
  document: TDocument;
}

interface UniqueKeyStorageTableDeleteResult {
  deleted: boolean;
}

interface UniqueKeyStorageTableInsertResult {
  upsert: boolean;
}

export interface UniqueKeyStorageTableHasMethod<TTable extends UniqueKeyStorageTable> {
  (key: UniqueKeyValuesOf<TTable>): Promise<UniqueKeyStorageTableHasResult>;
}

export interface UniqueKeyStorageTableGetMethod<TTable extends UniqueKeyStorageTable> {
  (
    key: UniqueKeyValuesOf<TTable>,
  ): Promise<UniqueKeyStorageTableGetResult<StorageTableDocumentOf<TTable>>>;
}

export interface UniqueKeyStorageTableDeleteMethod<TTable extends UniqueKeyStorageTable> {
  (key: UniqueKeyValuesOf<TTable>): Promise<UniqueKeyStorageTableDeleteResult>;
}

export interface UniqueKeyStorageTableInsertMethod<TTable extends UniqueKeyStorageTable> {
  (document: StorageTableDocumentOf<TTable>): Promise<UniqueKeyStorageTableInsertResult>;
}

export interface UniqueKeyStorageTableInsertManyMethod<TTable extends UniqueKeyStorageTable> {
  (documents: StorageTableDocumentOf<TTable>[]): Promise<void>;
}

interface UniqueKeyStorageTableListResult<TDocument extends Record<string, unknown>> {
  documents: TDocument[];
}

interface UniqueKeyStorageTableListOptions {
  /** Additional WHERE clause fragment (appended with AND). */
  where?: QueryFragment;
}

export interface UniqueKeyStorageTableListMethod<TTable extends UniqueKeyStorageTable> {
  (
    options?: UniqueKeyStorageTableListOptions,
  ): Promise<UniqueKeyStorageTableListResult<StorageTableDocumentOf<TTable>>>;
}

export interface UniqueKeyStorageTableClient<
  TTable extends UniqueKeyStorageTable,
> extends StorageTableClientBase<TTable> {
  has: UniqueKeyStorageTableHasMethod<TTable>;
  get: UniqueKeyStorageTableGetMethod<TTable>;
  delete: UniqueKeyStorageTableDeleteMethod<TTable>;
  insert: UniqueKeyStorageTableInsertMethod<TTable>;
  insertMany: UniqueKeyStorageTableInsertManyMethod<TTable>;
  list: UniqueKeyStorageTableListMethod<TTable>;
  /**
   * Creates the table if it does not exist. Other methods throw
   * `DBStorageTableError` with code `not_initialized` when the table is missing.
   * The `noemata config` command calls `ensureSchema` with operator credentials.
   */
  ensureSchema(signal: AbortSignal): Promise<void>;
}
