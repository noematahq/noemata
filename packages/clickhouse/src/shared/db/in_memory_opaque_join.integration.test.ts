import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fixedSizeBinary, float64, int32, list, utf8 } from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const evaluation = Table.fromArrays(
  { key: [1, 2, 3], value: [10, 20, 30] },
  { types: { key: int32(), value: int32() } },
);

const state = Table.fromArrays(
  {
    key: [1, 2, 4],
    history_values: [[1, 2, 3], [4, 5], [6]],
    history_levels: [['warning', 'warning', 'critical'], ['critical'], ['warning']],
  },
  { types: { key: int32(), history_values: list(float64()), history_levels: list(utf8()) } },
);

const dialect = clickhouseDialect.withQuerySettings({
  join_default_strictness: 'ALL',
  join_use_nulls: 1,
})!;

describe('opaque JOIN pass-through matches ClickHouse', () => {
  let client: ClickHouseClientLike;
  const controller = new AbortController();
  beforeAll(() => {
    client = createTestClient();
  });
  afterAll(async () => {
    controller.abort();
    await client.close();
  });

  it('an inner join carries list columns from either side untouched', async () => {
    // Inner joins never surface unmatched cells, so an opaque column
    // (a `list` with no scalar mapping) rides through as a pure identifier
    // pass-through — the executor copies the source cell.
    const sql = `
      SELECT
        c.key AS ckey,
        c.value AS value,
        p.history_values AS history_values,
        p.history_levels AS history_levels
      FROM evaluation AS c
      INNER JOIN state AS p ON c.key = p.key
      ORDER BY ckey
    `;
    const tables = new Map([
      ['evaluation', evaluation],
      ['state', state],
    ]);
    const { plan, parameters } = planInMemoryQuery(
      dialect.parseOrThrow(q.uncached, sql),
      inMemorySchemas(tables),
      {},
      dialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal },
      [
        dataTableToClickHouseExternal('evaluation', evaluation),
        dataTableToClickHouseExternal('state', state),
      ],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
  });

  it.each(['FULL JOIN', 'LEFT JOIN', 'RIGHT JOIN'])(
    'an outer %s carries list columns from the extended side with the empty-list default',
    async (join) => {
      const sql = `
        SELECT
          c.key AS ckey,
          p.key AS pkey,
          p.history_values AS history_values
        FROM evaluation AS c ${join} state AS p ON c.key = p.key
        ORDER BY ckey, pkey
      `;
      const tables = new Map([
        ['evaluation', evaluation],
        ['state', state],
      ]);
      const { plan, parameters } = planInMemoryQuery(
        dialect.parseOrThrow(q.uncached, sql),
        inMemorySchemas(tables),
        {},
        dialect,
      );
      if (!isInMemoryPlan(plan)) {
        throw new Error(plan.remote.reason);
      }
      const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
      const remote = await executeWithExternalTables(
        { query: sql, signal: controller.signal },
        [
          dataTableToClickHouseExternal('evaluation', evaluation),
          dataTableToClickHouseExternal('state', state),
        ],
        createTestConnection(),
        { text: sql, executed: sql },
        { work: { kind: 'panel' } },
      );
      expect(local.toRecords()).toEqual(remote.toRecords());
    },
  );

  it('an outer join over a non-list opaque column refuses at plan time', () => {
    // Only `List` and `LargeList` have a generic outer-fill (an empty
    // array); anything else — a decimal, a map, a struct, a fixed-size
    // binary — refuses at plan time so the executor never has to
    // synthesize an unknown default. This used to plan through and
    // throw at emit.
    const opaqueTable = Table.fromArrays(
      {
        key: [1, 2, 3],
        blob: [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6]), new Uint8Array([7, 8, 9])],
      },
      { types: { key: int32(), blob: fixedSizeBinary(3) } },
    );
    const tables = new Map([
      ['evaluation', evaluation],
      ['opaque', opaqueTable],
    ]);
    const { plan } = planInMemoryQuery(
      dialect.parseOrThrow(
        q.uncached,
        'SELECT c.key, p.blob FROM evaluation AS c LEFT JOIN opaque AS p ON c.key = p.key',
      ),
      inMemorySchemas(tables),
      {},
      dialect,
    );
    expect(isInMemoryPlan(plan)).toBe(false);
  });

  it('an ON expression that reads an opaque column still refuses', () => {
    const tables = new Map([
      ['evaluation', evaluation],
      ['state', state],
    ]);
    const { plan } = planInMemoryQuery(
      dialect.parseOrThrow(
        q.uncached,
        'SELECT c.key FROM evaluation AS c INNER JOIN state AS p ON c.key = p.key AND p.history_values IS NOT NULL',
      ),
      inMemorySchemas(tables),
      {},
      dialect,
    );
    // The opaque column has no scalar type, so any predicate that reads
    // it fails at expression planning; the join stays remote.
    expect(isInMemoryPlan(plan)).toBe(false);
  });
});
