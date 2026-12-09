import type {
  StorageTableBase,
  StorageTableClientBase,
} from '@noemata/client/storage/table_base.ts';

export interface ClickHouseStorageTableClientBaseOptions {}

export class ClickHouseStorageTableClientBase<
  TTable extends StorageTableBase,
> implements StorageTableClientBase<TTable> {
  protected readonly options: ClickHouseStorageTableClientBaseOptions;

  constructor(options?: ClickHouseStorageTableClientBaseOptions) {
    this.options = {
      ...options,
    };
  }
}
