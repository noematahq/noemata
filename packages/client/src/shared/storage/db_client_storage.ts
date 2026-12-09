import type { FileStoreClient } from '@noemata/cwd/file_store';
import type { FileStoreArea } from '@noemata/cwd/file_store/areas';
import type { UniqueKeyStorageTable, UniqueKeyStorageTableClient } from './unique_key_table.ts';

export interface DBClientStorage {
  unique<TTable extends UniqueKeyStorageTable>(table: TTable): UniqueKeyStorageTableClient<TTable>;
  /**
   * @param areas - the retention/indexing area policies the store applies
   *   (`resolveFileStoreAreas` for a deployment's configured retention);
   *   defaults to the system areas at their default retentions.
   */
  fileStore(options?: { areas?: readonly FileStoreArea[] }): Promise<FileStoreClient>;
}
