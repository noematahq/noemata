import { afterAll, expect } from 'vitest';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';
import { COLLECTOR_TABLES, createCollectorTables } from '../../shared/testing/collector_tables.ts';
import { createTestClient } from '../../shared/testing/test_client.ts';
import { ClickHouseWriter } from '../../shared/otel/writer.ts';
import { TABLE_NAMES, type TableKey } from '../../shared/otel/table_names.ts';
import { runOtelSinkContractTests } from '../../shared/otel/testing/otel_sink_test_suite.ts';
import { clickhouseClientInsertClient } from './insert_client.ts';

// One database session per file (shared chDB session / HTTP client); each
// test provisions its own uniquely-named database so the contract suite's
// per-test isolation holds without paying to reconnect.
let client: ClickHouseClientLike | undefined;

function getClient(): ClickHouseClientLike {
  client ??= createTestClient({ sessionId: 'otel-sink-round-trip' });
  return client;
}

const lifetime = new AbortController();

afterAll(async () => {
  lifetime.abort();
  await client?.close();
});

runOtelSinkContractTests({
  create: async () => {
    const c = getClient();
    const database = `otel_sink_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await c.command({ query: `CREATE DATABASE ${database}` });
    // The writer inserts into the tables a publication creates for the collector.
    await createCollectorTables(c, {
      database,
      owner: database,
      engine: 'MergeTree',
      tables: COLLECTOR_TABLES,
      signal: lifetime.signal,
    });

    const writer = new ClickHouseWriter({
      client: clickhouseClientInsertClient(c),
      database,
    });

    return {
      writer,
      async selectOne<T>(table: TableKey, columns: string): Promise<T> {
        const rs = await c.query({
          query: `SELECT ${columns} FROM ${database}.${TABLE_NAMES[table]} LIMIT 1`,
          format: 'JSONEachRow',
        });
        const rows = await rs.json<T>();
        expect(rows).toHaveLength(1);
        return rows[0];
      },
      dispose: async () => {
        await c.command({ query: `DROP DATABASE IF EXISTS ${database}` });
      },
    };
  },
});
