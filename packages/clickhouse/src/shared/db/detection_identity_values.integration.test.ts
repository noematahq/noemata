import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { int32, utf8 } from '@uwdata/flechette';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import {
  groupKey,
  identifyingValue,
} from '@noemata/frames/shared/workflows/records/identity_values.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const data = Table.fromArrays(
  {
    id: [1, 2, 3, 4, 5, 6, 7],
    a: ['checkout', null, '', '~', 'a,b', '~null', '~,'],
    b: ['eu', 'eu', null, '', 'x', 'y', 'z'],
  },
  { types: { id: int32(), a: utf8(), b: utf8() } },
);

describe('group keys and reference values match ClickHouse', () => {
  let client: ClickHouseClientLike;
  const controller = new AbortController();
  beforeAll(() => {
    client = createTestClient();
  });
  afterAll(async () => {
    controller.abort();
    await client.close();
  });

  /** Evaluates an expression in memory and ClickHouse, then compares the results. */
  async function evaluate(node: QueryExpressionNode): Promise<unknown[]> {
    const query = structuredQueryToNode({
      from: q.uncached.ident('ext'),
      select: [
        aliasedSelectItem<never, QueryExpressionNode>('id', q.uncached.ident('id')),
        aliasedSelectItem<never, QueryExpressionNode>('result', node),
      ],
      order_by: { by: { id: 'asc' } },
    });
    const tables = new Map([['ext', data]]);
    const { plan, parameters } = planInMemoryQuery(
      query,
      inMemorySchemas(tables),
      {},
      clickhouseDialect,
    );
    if (!isInMemoryPlan(plan)) {
      throw new Error(plan.remote.reason);
    }
    const local = executeInMemoryPlan(plan.in_memory, tables, { parameters, program: null });
    const sql = clickhouseDialect.render(query).sql;
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal },
      [dataTableToClickHouseExternal('ext', data)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(local.toRecords()).toEqual(remote.toRecords());
    return local.toRecords().map((row) => row.result);
  }

  it('encodes NULL, empty, and escaped values in group keys', async () => {
    const keys = await evaluate(groupKey(testInterning.cached, ['a']));
    expect(keys).toEqual(['checkout', '~null', '~empty', '~~', 'a~,b', '~~null', '~~~,']);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('joins ordered group values with commas', async () => {
    expect(await evaluate(groupKey(testInterning.cached, ['a', 'b']))).toEqual([
      'checkout,eu',
      '~null,eu',
      '~empty,~null',
      '~~,~empty',
      'a~,b,x',
      '~~null,y',
      '~~~,,z',
    ]);
    expect(await evaluate(groupKey(testInterning.cached, []))).toEqual(
      Array.from({ length: 7 }, () => '~'),
    );
  });

  it('returns NULL for empty or NULL reference components', async () => {
    expect(await evaluate(identifyingValue(testInterning.cached, q.uncached.ident('a')))).toEqual([
      'checkout',
      null,
      null,
      '~',
      'a,b',
      '~null',
      '~,',
    ]);
    const reference = await evaluate(
      q.uncached.call('concat', [
        q.uncached.string('@otel/services/'),
        identifyingValue(testInterning.cached, q.uncached.ident('b')),
      ]),
    );
    expect(reference.map((value) => value === null)).toEqual([
      false,
      false,
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it('matches ClickHouse replacement and NULL behavior', async () => {
    expect(
      await evaluate(
        q.uncached.call('replaceAll', [
          q.uncached.ident('a'),
          q.uncached.string('~'),
          q.uncached.string('-'),
        ]),
      ),
    ).toEqual(['checkout', null, '', '-', 'a,b', '-null', '-,']);
    expect(
      await evaluate(
        q.uncached.call('replaceAll', [
          q.uncached.ident('b'),
          q.uncached.string(''),
          q.uncached.string('-'),
        ]),
      ),
    ).toEqual(['eu', 'eu', null, '', 'x', 'y', 'z']);
  });
});
