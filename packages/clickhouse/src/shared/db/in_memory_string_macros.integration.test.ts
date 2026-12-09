import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { utf8, int32 } from '@uwdata/flechette';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { planInMemoryQuery } from '@noemata/sql/testing/plan_in_memory_query.ts';
import { isInMemoryPlan } from '@noemata/sql/plan/query_plan.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import { executeInMemoryPlan } from '@noemata/frames/shared/db/execute_in_memory_plan.ts';
import { inMemorySchemas } from '@noemata/frames/shared/db/in_memory_schema.ts';
import { Table } from '@noemata/table/table.ts';
import { encodeFrameIdSegments } from '@noemata/frames/shared/store/frame_id.ts';
import { createTestClient, createTestConnection } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';
import { dataTableToClickHouseExternal } from './clickhouse_external_table.ts';
import { executeWithExternalTables } from './execute_with_external_tables.ts';

const data = Table.fromArrays(
  {
    id: [1, 2, 3, 4],
    a: ['foo', 'bar', '', 'noemata.change'],
    b: ['/checkout/', '/cart/', '/', '/'],
    c: ['GET /api/x', "it's (a) *test*!", 'user@example.com', 'ünïcode ~ 100%'],
  },
  { types: { id: int32(), a: utf8(), b: utf8(), c: utf8() } },
);

describe('sha256_hex, encode_route_segment and concat values match ClickHouse', () => {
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
    {
      name: 'concat(a, b)',
      node: q.uncached.call('concat', [q.uncached.ident('a'), q.uncached.ident('b')]),
    },
    { name: 'sha256_hex(a)', node: q.uncached.sha256Hex(q.uncached.ident('a')) },
    {
      name: 'sha256_hex(concat(a, b))',
      node: q.uncached.sha256Hex(
        q.uncached.call('concat', [q.uncached.ident('a'), q.uncached.ident('b')]),
      ),
    },
    { name: 'encode_route_segment(c)', node: q.uncached.encodeRouteSegment(q.uncached.ident('c')) },
    {
      name: 'a frame id from a literal prefix and encode_route_segment',
      node: q.uncached.call('concat', [
        q.uncached.string('@otel/services/'),
        q.uncached.encodeRouteSegment(q.uncached.ident('c')),
      ]),
    },
    {
      name: 'sha256_hex over a fixed-string prefix and a dynamic operand',
      // The record-id shape: constant prefix strings the composer knows
      // (record type, workflow ref, kind, occurrence) concatenated with a
      // dynamic operand (`instance`, itself a concat of group columns).
      node: q.uncached.sha256Hex(
        q.uncached.call('concat', [
          q.uncached.string('noemata.change|'),
          q.uncached.ident('a'),
          q.uncached.string('|'),
          q.uncached.ident('b'),
        ]),
      ),
    },
  ])('$name plans locally and matches the remote result', async ({ node }) => {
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
  });

  it('encode_route_segment encodes as the router encodes a route segment', async () => {
    const query = structuredQueryToNode({
      from: q.uncached.ident('ext'),
      select: [
        aliasedSelectItem<never, QueryExpressionNode>('id', q.uncached.ident('id')),
        aliasedSelectItem<never, QueryExpressionNode>(
          'result',
          q.uncached.encodeRouteSegment(q.uncached.ident('c')),
        ),
      ],
      order_by: { by: { id: 'asc' } },
    });
    const sql = clickhouseDialect.render(query).sql;
    const remote = await executeWithExternalTables(
      { query: sql, signal: controller.signal },
      [dataTableToClickHouseExternal('ext', data)],
      createTestConnection(),
      { text: sql, executed: sql },
      { work: { kind: 'panel' } },
    );
    expect(remote.toRecords().map((row) => row.result)).toEqual(
      data.toRecords().map((row) => encodeFrameIdSegments([String(row.c)])),
    );
  });
});
