import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bool,
  float32,
  int32,
  int64,
  TimeUnit,
  Type,
  timestamp,
  Table as ArrowTable,
} from '@uwdata/flechette';
import { q } from '@noemata/sql/query_node.ts';
import { ClickHouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

function input(values: Record<string, (string | number | bigint | boolean | null)[]>) {
  const table = Table.fromArrays(values, {
    types: {
      k: int64(),
      v: int32(),
      wide: int64(),
      flag: bool(),
      f: float32(),
      t: timestamp(TimeUnit.MILLISECOND, 'UTC'),
    },
  });
  const arrow = table.toArrow();
  return Table.fromArrow(
    new ArrowTable(
      {
        ...arrow.schema,
        fields: arrow.schema.fields.map((field) => ({ ...field, nullable: field.name === 'k' })),
      },
      arrow.children,
    ),
  );
}
const left = input({
  k: [1n, 1n, 9007199254740993n, null],
  tag: ['a', 'b', 'c', 'd'],
  v: [4, 5, 6, 7],
  wide: [1n, 2n, 3n, 4n],
  flag: [true, false, true, false],
  f: [1.5, 2.5, 3.5, 4.5],
  t: [
    Date.UTC(2026, 7, 30, 12),
    Date.UTC(2026, 7, 30, 13),
    Date.UTC(2026, 7, 31),
    Date.UTC(1970, 0, 2),
  ],
});
const right = input({
  k: [1n, 1n, 9007199254740992n, null],
  label: ['x', 'y', 'z', 'n'],
  v: [4, 9, 6, 7],
  wide: [5n, 6n, 7n, 8n],
  flag: [false, true, false, true],
  f: [5.5, 6.5, 7.5, 8.5],
  t: [
    Date.UTC(2026, 7, 30, 13),
    Date.UTC(2026, 7, 30, 12),
    Date.UTC(2026, 7, 31),
    Date.UTC(1970, 0, 3),
  ],
});
const tables = new Map([
  ['l', left],
  ['r', right],
]);

describe.each([0, 1] as const)(
  'join values and types match ClickHouse with join_use_nulls=%s',
  (joinUseNulls) => {
    const settings = {
      join_use_nulls: joinUseNulls,
      join_default_strictness: 'ALL',
      aggregate_functions_null_for_empty: 0,
    };
    const dialect = new ClickHouseDialect(settings);
    let client: ClickHouseClientLike;
    const controller = new AbortController();
    beforeAll(() => {
      client = createTestClient();
    });
    afterAll(async () => {
      controller.abort();
      await client.close();
    });

    it.each([
      'SELECT l.k AS lk, r.k AS rk, l.tag, r.label FROM l INNER JOIN r ON l.k = r.k',
      'SELECT l.k AS lk, r.k AS rk, l.tag, r.label FROM l LEFT JOIN r ON l.k = r.k',
      'SELECT l.k AS lk, r.k AS rk, l.tag, r.label FROM l RIGHT JOIN r ON l.k = r.k',
      'SELECT l.k AS lk, r.k AS rk, l.tag, r.label FROM l FULL JOIN r ON l.k = r.k',
      'SELECT l.tag, r.label FROM l ALL INNER JOIN r ON l.k = r.k AND l.v = r.v',
      'SELECT l.tag, r.label FROM l ALL LEFT JOIN r ON l.k = r.k AND l.v > r.v',
      'SELECT l.tag, r.label FROM l ALL FULL JOIN r ON l.k = r.k AND l.v > r.v',
      'SELECT l.tag, r.label FROM l ALL LEFT JOIN r ON l.k = r.k WHERE r.k IS NULL',
      'SELECT l.tag, r.label FROM l CROSS JOIN r',
      'SELECT l.tag, r.wide AS wide, r.flag AS flag, r.f AS f FROM l ALL LEFT JOIN r ON l.k = r.k',
      'SELECT a.tag, r.label FROM (SELECT k, tag FROM l WHERE v > 4) AS a ALL INNER JOIN r ON a.k = r.k',
      'SELECT l.tag AS tag, r.label, s.tag AS other FROM l ALL INNER JOIN r ON l.k = r.k ALL INNER JOIN l AS s ON s.k = r.k',
      'SELECT l.tag, count(*) AS total FROM l ALL LEFT JOIN r ON l.k = r.k GROUP BY l.tag HAVING count(*) > 1 ORDER BY total DESC',
      'SELECT a.tag, r.label FROM (SELECT k, tag FROM l WHERE v > 100) AS a ALL FULL JOIN r ON a.k = r.k',
      // A temporal column as a join key, projected through an outer join
      // (the unmatched side reads NULL or the 1970 epoch default), compared,
      // and under `max`.
      'SELECT l.tag, r.label FROM l ALL FULL JOIN r ON l.t = r.t',
      'SELECT l.tag, r.t AS t FROM l ALL LEFT JOIN r ON l.k = r.k',
      'SELECT l.tag, r.label FROM l ALL LEFT JOIN r ON l.k = r.k WHERE l.t > r.t',
      'SELECT l.tag, max(r.t) AS latest FROM l ALL LEFT JOIN r ON l.k = r.k GROUP BY l.tag ORDER BY l.tag',
      'SELECT l.tag, min(r.t) AS earliest, max(r.t) AS latest FROM l ALL LEFT JOIN r ON l.k = r.k GROUP BY l.tag ORDER BY l.tag',
      'SELECT min(t) AS earliest, max(t) AS latest FROM l',
      'SELECT min(t) AS earliest FROM l WHERE v > 100',
      "SELECT min(r.t) AS earliest FROM l ALL LEFT JOIN r ON l.k = r.k WHERE l.tag = 'c'",
      // An ungrouped aggregate over an input the WHERE empties: one row, the
      // type default for a non-nullable argument and NULL for a nullable one.
      'SELECT max(v) AS value FROM l WHERE v > 100',
      'SELECT max(k) AS value FROM l WHERE v > 100',
      'SELECT count(*) AS n, max(t) AS latest FROM l WHERE v > 100',
      // An unqualified name reads the join column it names, in every clause.
      "SELECT label, count(*) AS n FROM l ALL INNER JOIN r ON l.k = r.k WHERE label != 'y' GROUP BY label",
      "SELECT r.label AS label, count(*) AS n FROM l ALL INNER JOIN r ON l.k = r.k WHERE label != 'y' GROUP BY label HAVING label != 'z'",
    ])('%s', async (sql) => {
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
        { query: sql, signal: controller.signal, clickhouse_settings: settings },
        [dataTableToClickHouseExternal('l', left), dataTableToClickHouseExternal('r', right)],
        createTestConnection(),
        { text: sql, executed: sql },
        { work: { kind: 'panel' } },
      );
      const records = (table: Table) =>
        table
          .toRecords()
          .map((row) =>
            JSON.stringify(row, (_key, value: unknown) =>
              typeof value === 'bigint' ? value.toString() : value,
            ),
          )
          .sort();
      expect(records(local)).toEqual(records(remote));
      // ClickHouse labels every timestamp it returns with the server's
      // timezone; the executor keeps UTC. The instant is the same.
      const fields = (table: Table) =>
        table.toArrow().schema.fields.map(({ name, type, nullable }) => ({
          name,
          type: type.typeId === Type.Timestamp ? { ...type, timezone: null } : type,
          nullable,
        }));
      expect(fields(local)).toEqual(fields(remote));
    });
  },
);
