type PrimitiveColumnType = 'keyword' | 'text' | 'datetime' | 'boolean';

type ColumnType = PrimitiveColumnType | { array: PrimitiveColumnType };

export interface StorageTableColumn {
  type: ColumnType;
  nullable: boolean;
}

interface PrimitiveColumnTypeToTSType {
  keyword: string;
  text: string;
  datetime: string;
  boolean: boolean;
}

export interface StorageTableColumnMap {
  [x: string]: StorageTableColumn;
}

interface StorageTableRetentionForever {
  forever: {};
}

interface StorageTableRetentionExpireAfter {
  expire_after: { days: number };
}

/**
 * How long a row remains after its most recent write. `expire_after` measures
 * idle time; each write restarts the retention period. Use `forever` to disable
 * expiration. The setting applies when the table is created. Existing tables
 * require a DDL change to update retention (for ClickHouse, `ALTER TABLE … MODIFY TTL`).
 */
export type StorageTableRetention = StorageTableRetentionForever | StorageTableRetentionExpireAfter;

export interface StorageTableBase<
  TColumnMap extends StorageTableColumnMap = StorageTableColumnMap,
> {
  name: string;
  columns: TColumnMap;
  retention: StorageTableRetention;
}

type ValueOfColumn<TColumn extends StorageTableColumn> =
  | (TColumn['nullable'] extends true ? undefined : never)
  | (TColumn['type'] extends PrimitiveColumnType
      ? PrimitiveColumnTypeToTSType[TColumn['type']]
      : TColumn['type'] extends { array: infer TElement extends PrimitiveColumnType }
        ? PrimitiveColumnTypeToTSType[TElement][]
        : never);

export type StorageTableDocumentOf<TTable extends StorageTableBase> = {
  [K in keyof TTable['columns']]: ValueOfColumn<TTable['columns'][K]>;
};

export interface StorageTableClientBase<_TTable extends StorageTableBase> {}
