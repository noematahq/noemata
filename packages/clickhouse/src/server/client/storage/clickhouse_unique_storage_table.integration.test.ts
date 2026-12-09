import pick from 'lodash-es/pick.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { UniqueKeyStorageTable } from '@noemata/client/storage/unique_key_table.ts';
import { DBStorageTableError } from '@noemata/client/storage/errors.ts';
import { hash } from '@noemata/std/server/hash.ts';
import type { ClickHouseClientLike } from '../../../shared/db/clickhouse_client_like.ts';
import { createTestClient, TEST_CLICKHOUSE_URL } from '../../../shared/testing/test_client.ts';
import { ClickHouseChannel } from '../channel.ts';
import { ClickHouseUniqueKeyStorageTableClient } from './clickhouse_unique_storage_table_client.ts';

function uniqueSuffix() {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function tableName(name: string): string {
  return `${name}_${uniqueSuffix()}`;
}

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

describe('ClickHouseUniqueKeyStorageTableClient', () => {
  let client: ClickHouseClientLike;
  const tablesToCleanup = new Set<string>();

  beforeAll(async () => {
    client = createTestClient();
  });

  afterEach(async () => {
    for (const name of tablesToCleanup) {
      await client.command({
        query: `DROP TABLE IF EXISTS ${name}`,
      });
    }
    tablesToCleanup.clear();
  });

  afterAll(async () => {
    await client.close();
  });

  function createUserTable() {
    const table = {
      name: tableName('test_users'),
      keys: ['id'] as const,
      columns: {
        id: { type: 'keyword', nullable: false },
        name: { type: 'text', nullable: false },
        email: { type: 'keyword', nullable: false },
        active: { type: 'boolean', nullable: false },
      },
      retention: { forever: {} },
    } as const satisfies UniqueKeyStorageTable;
    tablesToCleanup.add(table.name);
    return table;
  }

  function createCompositeKeyTable() {
    const table = {
      name: tableName('test_composite'),
      keys: ['tenantId', 'userId'] as const,
      columns: {
        tenantId: { type: 'keyword', nullable: false },
        userId: { type: 'keyword', nullable: false },
        role: { type: 'keyword', nullable: false },
      },
      retention: { forever: {} },
    } as const satisfies UniqueKeyStorageTable;
    tablesToCleanup.add(table.name);
    return table;
  }

  async function countRows(name: string): Promise<number> {
    const resultSet = await client.query({
      query: `SELECT count() AS count FROM ${name}`,
      format: 'JSONEachRow',
    });
    const rows = await resultSet.json<{ count: number | string }>();
    return Number(rows[0]?.count ?? 0);
  }

  async function countRowsForId(name: string, id: string): Promise<number> {
    const resultSet = await client.query({
      query: `SELECT count() AS count
              FROM ${name}
              WHERE _id = {id:String}`,
      format: 'JSONEachRow',
      query_params: { id },
    });
    const rows = await resultSet.json<{ count: number | string }>();
    return Number(rows[0]?.count ?? 0);
  }

  async function countRowsForIdFinal(name: string, id: string): Promise<number> {
    const resultSet = await client.query({
      query: `SELECT count() AS count
              FROM ${name} FINAL
              WHERE _id = {id:String}`,
      format: 'JSONEachRow',
      query_params: { id },
    });
    const rows = await resultSet.json<{ count: number | string }>();
    return Number(rows[0]?.count ?? 0);
  }

  it('inserts, gets, and has documents once ensureSchema created the table', async () => {
    const table = createUserTable();
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    await tableClient.ensureSchema(signal);

    const insertResult = await tableClient.insert({
      id: 'user-1',
      name: 'John Doe',
      email: 'john@example.com',
      active: true,
    });

    expect(insertResult.upsert).toBe(false);
    expect(await tableClient.has({ id: 'user-1' })).toEqual({ found: true });
    expect(await tableClient.get({ id: 'user-1' })).toEqual({
      document: {
        id: 'user-1',
        name: 'John Doe',
        email: 'john@example.com',
        active: true,
      },
    });
  });

  it('returns upsert=true on updates for the same key', async () => {
    const table = createUserTable();
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    await tableClient.ensureSchema(signal);

    await tableClient.insert({
      id: 'user-1',
      name: 'John Doe',
      email: 'john@example.com',
      active: true,
    });

    const result = await tableClient.insert({
      id: 'user-1',
      name: 'John Updated',
      email: 'john.updated@example.com',
      active: false,
    });

    expect(result.upsert).toBe(true);
    expect(await tableClient.get({ id: 'user-1' })).toEqual({
      document: {
        id: 'user-1',
        name: 'John Updated',
        email: 'john.updated@example.com',
        active: false,
      },
    });
  });

  it('uses tombstones for deletes and keeps append-only history', async () => {
    const table = createUserTable();
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    await tableClient.ensureSchema(signal);

    await tableClient.insert({
      id: 'user-1',
      name: 'John Doe',
      email: 'john@example.com',
      active: true,
    });

    expect(await tableClient.delete({ id: 'user-1' })).toEqual({ deleted: true });
    expect(await tableClient.has({ id: 'user-1' })).toEqual({ found: false });

    await expect(tableClient.get({ id: 'user-1' })).rejects.toMatchObject({
      name: 'DBTableError',
      code: 'document_not_found',
      table: `default.${table.name}`,
    });

    // Same key can be inserted again after tombstoning; this is not an upsert.
    expect(
      await tableClient.insert({
        id: 'user-1',
        name: 'John Recreated',
        email: 'john.recreated@example.com',
        active: true,
      }),
    ).toEqual({ upsert: false });

    expect(await tableClient.has({ id: 'user-1' })).toEqual({ found: true });
    expect(await countRows(table.name)).toBe(3);
  });

  it('keeps delete idempotent after a tombstone already exists', async () => {
    const table = createUserTable();
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    await tableClient.ensureSchema(signal);

    await tableClient.insert({
      id: 'user-1',
      name: 'John Doe',
      email: 'john@example.com',
      active: true,
    });

    expect(await tableClient.delete({ id: 'user-1' })).toEqual({ deleted: true });
    expect(await tableClient.delete({ id: 'user-1' })).toEqual({ deleted: false });
    expect(await countRows(table.name)).toBe(2);
  });

  it('refuses every operation until ensureSchema creates the table, and never creates it itself', async () => {
    const table = createUserTable();
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    const notInitialized = { name: 'DBTableError', code: 'not_initialized' };
    await expect(tableClient.has({ id: 'user-1' })).rejects.toMatchObject(notInitialized);
    await expect(tableClient.get({ id: 'user-1' })).rejects.toMatchObject(notInitialized);
    await expect(tableClient.list()).rejects.toMatchObject(notInitialized);
    await expect(
      tableClient.insert({ id: 'user-1', name: 'John', email: 'john@example.com', active: true }),
    ).rejects.toMatchObject(notInitialized);
    await expect(tableClient.delete({ id: 'user-1' })).rejects.toMatchObject(notInitialized);

    await tableClient.ensureSchema(signal);
    await tableClient.ensureSchema(signal);
    expect(await tableClient.has({ id: 'user-1' })).toEqual({ found: false });
  });

  it('returns false for has/delete when the key is missing', async () => {
    const table = createUserTable();
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    await tableClient.ensureSchema(signal);

    expect(await tableClient.has({ id: 'missing' })).toEqual({ found: false });
    expect(await tableClient.delete({ id: 'missing' })).toEqual({ deleted: false });
  });

  it('throws document_not_found on get() for missing documents', async () => {
    const table = createUserTable();
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    await tableClient.ensureSchema(signal);

    await expect(tableClient.get({ id: 'missing' })).rejects.toBeInstanceOf(DBStorageTableError);
    await expect(tableClient.get({ id: 'missing' })).rejects.toMatchObject({
      name: 'DBTableError',
      code: 'document_not_found',
      table: `default.${table.name}`,
    });
  });

  it('uses deterministic hashed ids for composite keys', async () => {
    const table = createCompositeKeyTable();
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    await tableClient.ensureSchema(signal);

    await tableClient.insert({
      tenantId: 'tenant-1',
      userId: 'user-1',
      role: 'admin',
    });

    expect(
      await tableClient.has({
        userId: 'user-1',
        tenantId: 'tenant-1',
      }),
    ).toEqual({ found: true });

    // Extra key payload members do not alter the derived hash id.
    expect(
      await tableClient.has({
        tenantId: 'tenant-1',
        userId: 'user-1',
        ignored: 'x',
      } as { tenantId: string; userId: string }),
    ).toEqual({ found: true });

    const expectedId = hash(
      pick(
        {
          tenantId: 'tenant-1',
          userId: 'user-1',
          ignored: 'x',
        },
        table.keys,
      ),
    );

    const resultSet = await client.query({
      query: `SELECT count() AS count
              FROM ${table.name}
              WHERE _id = {id:String}`,
      format: 'JSONEachRow',
      query_params: { id: expectedId },
    });
    const rows = await resultSet.json<{ count: number | string }>();
    expect(Number(rows[0].count)).toBe(1);
  });

  it('refuses writes once the table is dropped instead of recreating it', async () => {
    const table = createUserTable();
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    await tableClient.ensureSchema(signal);

    await tableClient.insert({
      id: 'user-1',
      name: 'John Doe',
      email: 'john@example.com',
      active: true,
    });

    await client.command({
      query: `DROP TABLE IF EXISTS ${table.name}`,
    });

    await expect(
      tableClient.insert({
        id: 'user-2',
        name: 'Jane Doe',
        email: 'jane@example.com',
        active: false,
      }),
    ).rejects.toMatchObject({ code: 'not_initialized' });
  });

  it('handles concurrent writes for the same key and keeps one winning row', async () => {
    const table = createUserTable();
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    await tableClient.ensureSchema(signal);

    const writes = Array.from({ length: 20 }, (_, index) => ({
      id: 'user-1',
      name: `User ${index}`,
      email: `user-${index}@example.com`,
      active: index % 2 === 0,
    }));

    await Promise.all(writes.map((document) => tableClient.insert(document)));

    expect(await tableClient.has({ id: 'user-1' })).toEqual({ found: true });
    const got = await tableClient.get({ id: 'user-1' });
    expect(writes.some((document) => document.email === got.document.email)).toBe(true);

    const id = hash(pick({ id: 'user-1' }, table.keys));
    expect(await countRowsForId(table.name, id)).toBeGreaterThan(0);
    expect(await countRowsForIdFinal(table.name, id)).toBe(1);
  });

  describe('retention', () => {
    async function showCreateTable(name: string): Promise<string> {
      const resultSet = await client.query({
        query: `SHOW CREATE TABLE ${name}`,
        format: 'JSONEachRow',
      });
      const rows = await resultSet.json<{ statement: string }>();
      return rows[0]?.statement ?? '';
    }

    it('emits no TTL for forever retention', async () => {
      const table = {
        name: tableName('test_retention_forever'),
        keys: ['id'] as const,
        columns: { id: { type: 'keyword', nullable: false } },
        retention: { forever: {} },
      } as const satisfies UniqueKeyStorageTable;
      tablesToCleanup.add(table.name);
      const tableClient = new ClickHouseUniqueKeyStorageTableClient({
        client,
        table,
        database: 'default',
      });

      await tableClient.ensureSchema(signal);

      expect(await showCreateTable(table.name)).not.toContain('TTL');
    });

    it('emits a TTL anchored on _written_at for expire_after retention', async () => {
      const table = {
        name: tableName('test_retention_expiring'),
        keys: ['id'] as const,
        columns: { id: { type: 'keyword', nullable: false } },
        retention: { expire_after: { days: 7 } },
      } as const satisfies UniqueKeyStorageTable;
      tablesToCleanup.add(table.name);
      const tableClient = new ClickHouseUniqueKeyStorageTableClient({
        client,
        table,
        database: 'default',
      });

      await tableClient.ensureSchema(signal);

      expect(await showCreateTable(table.name)).toContain('TTL _written_at + toIntervalDay(7)');
    });

    it('rejects a retention that would not be safe to interpolate', async () => {
      const table = {
        name: tableName('test_retention_invalid'),
        keys: ['id'] as const,
        columns: { id: { type: 'keyword', nullable: false } },
        retention: { expire_after: { days: 1.5 } },
      } as const satisfies UniqueKeyStorageTable;
      const tableClient = new ClickHouseUniqueKeyStorageTableClient({
        client,
        table,
        database: 'default',
      });

      await expect(tableClient.ensureSchema(signal)).rejects.toThrow(
        'Retention must be a positive whole number of days, got: 1.5',
      );
    });
  });

  it('rejects invalid table identifiers', async () => {
    const table = {
      name: 'test-users-invalid',
      keys: ['id'] as const,
      columns: {
        id: { type: 'keyword', nullable: false },
      },
      retention: { forever: {} },
    } as const satisfies UniqueKeyStorageTable;
    const tableClient = new ClickHouseUniqueKeyStorageTableClient({
      client,
      table,
      database: 'default',
    });
    await expect(tableClient.ensureSchema(signal)).rejects.toThrow(
      'Invalid ClickHouse table identifier',
    );
    await expect(tableClient.has({ id: 'x' })).rejects.toThrow(
      'Invalid ClickHouse table identifier',
    );
  });

  it('rejects API key authentication', () => {
    const connection = new ClickHouseChannel({
      hosts: TEST_CLICKHOUSE_URL,
      coordination: 'none',
    });

    expect(() => connection.as({ auth: { api_key: 'test' }, database: 'default' })).toThrow(
      'ClickHouse database does not support API key authentication.',
    );
  });
});
