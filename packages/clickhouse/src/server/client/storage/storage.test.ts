import { describe, expect, it, vi } from 'vitest';
import type { ClickHouseClientLike } from '../../../shared/db/clickhouse_client_like.ts';
import { ClickHouseConnection } from '../connection.ts';

describe('ClickHouseClientStorage', () => {
  it('opens the file store without sending a query', async () => {
    // ClickHouse refuses every statement on a connection bound to a database that does not exist yet.
    const query = vi.fn(async () => {
      throw new Error('Database noemata_new does not exist.');
    });
    const client = { query } as unknown as ClickHouseClientLike;
    const connection = new ClickHouseConnection({
      compression: true,
      auth: { username: 'default', password: '' },
      database: 'noemata_new',
      client,
      adminClient: client,
      hosts: 'http://127.0.0.1:8123',
      limiter: undefined,
      coordination: null,
    });
    await connection.storage('noemata_new').fileStore();
    expect(query).not.toHaveBeenCalled();
  });
});
