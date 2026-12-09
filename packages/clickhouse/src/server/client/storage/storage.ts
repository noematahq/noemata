import { NOEMATA_TABLE_PREFIX } from '@noemata/app-config/config/db/db_config.ts';
import type { DBClientStorage } from '@noemata/client/storage/db_client_storage.ts';
import type {
  UniqueKeyStorageTable,
  UniqueKeyStorageTableClient,
} from '@noemata/client/storage/unique_key_table.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { DEFAULT_FILE_STORE_AREAS, type FileStoreArea } from '@noemata/cwd/file_store/areas';
import type { ClickHouseClientLike } from '../../../shared/db/clickhouse_client_like.ts';
import { ClickHouseFileStoreClient } from '../../fs/create_clickhouse_file_store_client.ts';
import { ClickHouseUniqueKeyStorageTableClient } from './clickhouse_unique_storage_table_client.ts';

export class ClickHouseClientStorage implements DBClientStorage {
  private readonly client: ClickHouseClientLike;
  private readonly username: string | null;
  private readonly database: string;
  private readonly coordination: Coordinator | null;

  constructor(
    client: ClickHouseClientLike,
    {
      database,
      username,
      coordination,
    }: {
      /** The username in the credentials, or `null` when the credentials have no username. */
      username: string | null;
      /** Deployment database for the tables this storage reads and writes. */
      database: string;
      /** The connection's coordinator, which serializes `ifAbsent` creates. */
      coordination: Coordinator | null;
    },
  ) {
    this.client = client;
    this.username = username;
    this.database = database;
    this.coordination = coordination;
  }

  unique<TTable extends UniqueKeyStorageTable>(table: TTable): UniqueKeyStorageTableClient<TTable> {
    return new ClickHouseUniqueKeyStorageTableClient({
      client: this.client,
      table: {
        ...table,
        name: `${NOEMATA_TABLE_PREFIX}_${table.name}`,
      },
      database: this.database,
    });
  }

  async fileStore({
    areas,
  }: {
    areas?: readonly FileStoreArea[];
  } = {}): Promise<ClickHouseFileStoreClient> {
    return new ClickHouseFileStoreClient({
      client: this.client,
      prefix: NOEMATA_TABLE_PREFIX,
      username: this.username,
      encryption: null,
      coordination: this.coordination,
      // Callers with a deployment retention config resolve their own list
      // (resolveFileStoreAreas); the defaults cover everything else.
      areas: areas ?? DEFAULT_FILE_STORE_AREAS,
      database: this.database,
    });
  }
}
