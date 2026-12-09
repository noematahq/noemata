import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { prependMissingGroupByDimensions } from '@noemata/sql/prepend_group_by_dimensions.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
import type { QueryTableNode } from '@noemata/sql/query_node.ts';
import type { DynamicStructuredQuery } from '@noemata/sql/structured_query.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { createTestClient } from '../testing/test_client.ts';
import type { ClickHouseClientLike } from './clickhouse_client_like.ts';

function uniqueSuffix() {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Integration tests for the node-based structured-query renderer
 * (`structuredQueryToNode` + `clickhouseDialect.render`, the successor to
 * `compileStructuredQuery`). The unit tests assert SQL text; these assert
 * that the emitted SQL is accepted by ClickHouse and returns the expected
 * rows — in particular that parameter de-duplication across nesting levels
 * binds correctly. Nested queries are expressed with `structuredQueryToNode(...)`.
 */
describe('structuredQueryToNode (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  const tablesToCleanup: string[] = [];

  beforeAll(async () => {
    client = createTestClient();
  });

  afterEach(async () => {
    for (const table of tablesToCleanup) {
      await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
    }
    tablesToCleanup.length = 0;
  });

  afterAll(async () => {
    await client.close();
  });

  async function createTable(name: string, schema: string): Promise<string> {
    const fullName = `${name}_${uniqueSuffix()}`;
    tablesToCleanup.push(fullName);
    await client.command({
      query: `CREATE TABLE ${fullName} (${schema}) ENGINE = MergeTree ORDER BY tuple()`,
    });
    return fullName;
  }

  async function insertRows(table: string, values: Record<string, unknown>[]): Promise<void> {
    await client.insert({ table, values, format: 'JSONEachRow' });
  }

  async function execute(
    query: DynamicStructuredQuery<QueryTableNode>,
  ): Promise<Record<string, unknown>[]> {
    const compiled = clickhouseDialect.render(
      structuredQueryToNode(prependMissingGroupByDimensions(query)),
    );
    const result = await client.query({
      query: compiled.sql,
      query_params: compiled.parameters,
      format: 'JSONEachRow',
    });
    return (await result.json()) as Record<string, unknown>[];
  }

  it('executes a FROM-subquery against real data', async () => {
    const table = await createTable('spans', 'Duration UInt64, ServiceName String');
    await insertRows(table, [
      { Duration: 50, ServiceName: 'web' },
      { Duration: 250, ServiceName: 'web' },
      { Duration: 800, ServiceName: 'api' },
    ]);

    const rows = await execute({
      from: structuredQueryToNode({ from: table, where: 'Duration > 100' }),
      select: { as: { total: 'count()' } },
    });

    expect(rows).toHaveLength(1);
    expect(Number(rows[0].total)).toBe(2);
  });

  it('executes a UNION ALL with trailing clauses against real data', async () => {
    const table = await createTable('spans', 'Duration UInt64, ServiceName String');
    await insertRows(table, [
      { Duration: 50, ServiceName: 'web' },
      { Duration: 250, ServiceName: 'web' },
      { Duration: 800, ServiceName: 'api' },
    ]);

    const rows = await execute({
      union_all: [
        structuredQueryToNode({
          from: table,
          select: ['ServiceName', 'Duration'],
          where: 'Duration > 100',
        }),
        structuredQueryToNode({
          from: table,
          select: ['ServiceName', 'Duration'],
          where: 'Duration < 100',
        }),
      ],
      order_by: { by: { Duration: 'DESC' } },
      limit: 2,
    });

    expect(rows.map((row) => [row.ServiceName, Number(row.Duration)])).toEqual([
      ['api', 800],
      ['web', 250],
    ]);
  });

  it("keeps an arm's own CTE from the arms after it", async () => {
    const table = await createTable('spans', 'n UInt64');
    await insertRows(table, [{ n: 1 }, { n: 2 }, { n: 3 }]);

    const rows = await execute({
      union_all: [
        structuredQueryToNode({ with: { [table]: { cte: 'SELECT 1 AS n' } }, from: table }),
        table,
      ],
      order_by: { by: { n: 'ASC' } },
    });

    expect(rows.map((row) => Number(row.n))).toEqual([1, 1, 2, 3]);
  });

  it('executes a single CTE that the outer query references', async () => {
    const table = await createTable('spans', 'Duration UInt64, ServiceName String');
    await insertRows(table, [
      { Duration: 100, ServiceName: 'web' },
      { Duration: 200, ServiceName: 'web' },
      { Duration: 600, ServiceName: 'api' },
    ]);

    const rows = await execute({
      with: { high_lat: { cte: structuredQueryToNode({ from: table, where: 'Duration > 150' }) } },
      from: 'high_lat',
      select: { as: { total: 'count()' } },
    });

    expect(rows).toHaveLength(1);
    expect(Number(rows[0].total)).toBe(2);
  });

  it('executes multiple CTEs where later CTEs reference earlier ones', async () => {
    const table = await createTable('spans', 'Duration UInt64, ServiceName String');
    await insertRows(table, [
      { Duration: 100, ServiceName: 'web' },
      { Duration: 200, ServiceName: 'web' },
      { Duration: 600, ServiceName: 'api' },
      { Duration: 700, ServiceName: 'api' },
    ]);

    const rows = await execute({
      with: {
        high_lat: { cte: structuredQueryToNode({ from: table, where: 'Duration > 150' }) },
        by_service: {
          cte: structuredQueryToNode({
            from: 'high_lat',
            select: ['ServiceName', { as: { cnt: 'count()' } }],
            group_by: 'ServiceName',
          }),
        },
      },
      from: 'by_service',
      order_by: { by: { ServiceName: 'ASC' } },
    });

    expect(rows).toEqual([
      { ServiceName: 'api', cnt: 2 },
      { ServiceName: 'web', cnt: 1 },
    ]);
  });

  it('executes a nested WITH inside a CTE body', async () => {
    const table = await createTable('spans', 'Duration UInt64');
    await insertRows(table, [{ Duration: 100 }, { Duration: 200 }, { Duration: 300 }]);

    const rows = await execute({
      with: {
        outer_cte: {
          cte: structuredQueryToNode({
            with: {
              inner_cte: { cte: structuredQueryToNode({ from: table, where: 'Duration >= 200' }) },
            },
            from: 'inner_cte',
          }),
        },
      },
      from: 'outer_cte',
      select: { as: { total: 'count()' } },
    });

    expect(rows).toHaveLength(1);
    expect(Number(rows[0].total)).toBe(2);
  });

  it('combines a top-level WITH and a FROM-subquery', async () => {
    const table = await createTable('spans', 'Duration UInt64, ServiceName String');
    await insertRows(table, [
      { Duration: 100, ServiceName: 'web' },
      { Duration: 300, ServiceName: 'web' },
      { Duration: 800, ServiceName: 'api' },
    ]);

    const rows = await execute({
      with: { high_lat: { cte: structuredQueryToNode({ from: table, where: 'Duration > 200' }) } },
      from: structuredQueryToNode({ from: 'high_lat', select: 'ServiceName' }),
      select: { as: { total: 'count()' } },
      group_by: 'ServiceName',
      order_by: { by: { ServiceName: 'ASC' } },
    });

    expect(rows).toEqual([
      { ServiceName: 'api', total: 1 },
      { ServiceName: 'web', total: 1 },
    ]);
  });

  it('executes an INNER JOIN with an ON predicate against real data', async () => {
    const spans = await createTable('spans', 'TraceId String, ServiceName String');
    const services = await createTable('services', 'Name String, Team String');
    await insertRows(spans, [
      { TraceId: 't1', ServiceName: 'web' },
      { TraceId: 't2', ServiceName: 'api' },
      { TraceId: 't3', ServiceName: 'unknown' },
    ]);
    await insertRows(services, [
      { Name: 'web', Team: 'frontend' },
      { Name: 'api', Team: 'backend' },
    ]);

    const rows = await execute({
      from: spans,
      as: 's',
      inner_join: { from: services, as: 'svc', on: 's.ServiceName = svc.Name' },
      select: ['s.TraceId AS TraceId', 'svc.Team AS Team'],
      order_by: { by: { TraceId: 'ASC' } },
    });

    expect(rows).toEqual([
      { TraceId: 't1', Team: 'frontend' },
      { TraceId: 't2', Team: 'backend' },
    ]);
  });

  it('executes a JOIN with a USING column list against real data', async () => {
    const left = await createTable('left_rel', 'id UInt32, x String');
    const right = await createTable('right_rel', 'id UInt32, y String');
    await insertRows(left, [
      { id: 1, x: 'a1' },
      { id: 2, x: 'a2' },
    ]);
    await insertRows(right, [
      { id: 1, y: 'b1' },
      { id: 3, y: 'b3' },
    ]);

    // Renders `USING ("id")` — dialect-quoted identifiers, verified to execute.
    const rows = await execute({
      from: left,
      inner_join: { from: right, using: 'id' },
      select: ['id', 'x', 'y'],
      order_by: { by: { id: 'ASC' } },
    });

    expect(rows).toEqual([{ id: 1, x: 'a1', y: 'b1' }]);
  });

  it('executes a LEFT JOIN onto a derived-table subquery with a bound parameter', async () => {
    const spans = await createTable('spans', 'TraceId String, ServiceName String');
    const errors = await createTable('errors', 'ServiceName String, Count UInt32');
    await insertRows(spans, [
      { TraceId: 't1', ServiceName: 'web' },
      { TraceId: 't2', ServiceName: 'api' },
    ]);
    await insertRows(errors, [
      { ServiceName: 'web', Count: 10 },
      { ServiceName: 'api', Count: 2 },
    ]);

    const rows = await execute({
      from: spans,
      as: 's',
      left_join: {
        from: structuredQueryToNode({
          from: errors,
          where: { sql: 'Count > {min:UInt32}', parameters: { min: 5 } },
        }),
        as: 'e',
        on: 's.ServiceName = e.ServiceName',
      },
      select: ['s.TraceId AS TraceId', 'e.Count AS ErrorCount'],
      order_by: { by: { TraceId: 'ASC' } },
    });

    // Only `web` has an error row above the threshold; `api`'s LEFT-join side is
    // absent, so its aggregate column comes back as the type default (0).
    expect(rows).toEqual([
      { TraceId: 't1', ErrorCount: 10 },
      { TraceId: 't2', ErrorCount: 0 },
    ]);
  });

  it('executes a join whose unaliased operands are derived tables', async () => {
    const runs = await createTable('runs', 'WorkflowRef String, RunId String, Timestamp UInt32');
    const catalog = await createTable('catalog', 'ref String, enabled Bool');
    await insertRows(runs, [
      { WorkflowRef: 'a', RunId: 'r1', Timestamp: 1 },
      { WorkflowRef: 'a', RunId: 'r1', Timestamp: 3 },
      { WorkflowRef: 'b', RunId: 'r2', Timestamp: 2 },
    ]);
    await insertRows(catalog, [
      { ref: 'a', enabled: true },
      { ref: 'b', enabled: false },
    ]);

    const rows = await execute({
      from: structuredQueryToNode({
        from: runs,
        select: ['WorkflowRef', 'RunId', { as: { RunAt: 'max(Timestamp)' } }],
        group_by: ['WorkflowRef', 'RunId'],
      }),
      inner_join: {
        from: structuredQueryToNode({ from: catalog, select: ['ref'], where: 'enabled' }),
        on: 'WorkflowRef = ref',
      },
      select: ['WorkflowRef', 'RunId', 'RunAt'],
    });

    expect(rows).toEqual([{ WorkflowRef: 'a', RunId: 'r1', RunAt: 3 }]);
  });

  it('parameter rename across nesting levels binds correctly at the server', async () => {
    const table = await createTable('spans', 'Duration UInt64, ServiceName String');
    await insertRows(table, [
      { Duration: 50, ServiceName: 'web' },
      { Duration: 250, ServiceName: 'web' },
      { Duration: 800, ServiceName: 'api' },
    ]);

    // Same placeholder name `min` declared with different values at three
    // nesting levels — the renderer renames the colliding ones. The server
    // must bind all three independently.
    const rows = await execute({
      with: {
        cte_lvl: {
          cte: structuredQueryToNode({
            from: table,
            where: { sql: 'Duration > {min:UInt32}', parameters: { min: 0 } },
          }),
        },
      },
      from: structuredQueryToNode({
        from: 'cte_lvl',
        where: { sql: 'Duration > {min:UInt32}', parameters: { min: 100 } },
      }),
      where: { sql: 'Duration > {min:UInt32}', parameters: { min: 500 } },
      select: { as: { total: 'count()' } },
    });

    expect(rows).toHaveLength(1);
    expect(Number(rows[0].total)).toBe(1);
  });

  it('preserves identical-value parameters across nesting (no rename)', async () => {
    const table = await createTable('spans', 'Duration UInt64, ServiceName String');
    await insertRows(table, [
      { Duration: 100, ServiceName: 'web' },
      { Duration: 200, ServiceName: 'api' },
    ]);

    // Same name AND same value at CTE-level and outer-level → not renamed,
    // single bound parameter on the wire.
    const rows = await execute({
      with: {
        c: {
          cte: structuredQueryToNode({
            from: table,
            where: { sql: 'ServiceName = {svc:String}', parameters: { svc: 'web' } },
          }),
        },
      },
      from: 'c',
      where: { sql: 'ServiceName = {svc:String}', parameters: { svc: 'web' } },
      select: { as: { total: 'count()' } },
    });

    expect(rows).toHaveLength(1);
    expect(Number(rows[0].total)).toBe(1);
  });

  it('a map-form grouping_sets returns per-set rows in one scan', async () => {
    // Nullable(String) so the omitted-dimension row's ServiceName is real
    // NULL, not the String type default (`''`). The GROUPING() sentinel is the
    // authoritative discriminator; column-value NULLs are a convenience.
    const table = await createTable('spans', 'ServiceName Nullable(String), Duration UInt64');
    await insertRows(table, [
      { ServiceName: 'web', Duration: 100 },
      { ServiceName: 'web', Duration: 300 },
      { ServiceName: 'api', Duration: 500 },
    ]);

    const rows = await execute({
      from: table,
      select: [{ as: { grouping: { grouping: {} }, total: 'sum(Duration)' } }],
      group_by: {
        grouping_sets: {
          by_service: ['ServiceName'],
          total: [],
        },
      },
      order_by: 'grouping ASC, ServiceName ASC',
    });

    // The map key labels each set, the union of dimensions is projected as a
    // column (NULL where a set omits it, given a Nullable column), and the
    // shared scan yields three rows: two per-service, one grand total.
    expect(rows).toEqual([
      { ServiceName: 'api', grouping: 'by_service', total: 500 },
      { ServiceName: 'web', grouping: 'by_service', total: 400 },
      { ServiceName: null, grouping: 'total', total: 900 },
    ]);
  });

  it('a downstream filter on GROUPING() slices a single set from the shared scan', async () => {
    const table = await createTable('spans', 'ServiceName String, Duration UInt64');
    await insertRows(table, [
      { ServiceName: 'web', Duration: 100 },
      { ServiceName: 'web', Duration: 300 },
      { ServiceName: 'api', Duration: 500 },
    ]);

    // The pattern the design elaborated on: one grouping-sets scan exposed as
    // a CTE, then a downstream query filters `grouping = '<set>'` to read one
    // set at a time. The downstream slice returns exactly the shape a plain
    // `group_by: ['ServiceName']` would.
    const rows = await execute({
      with: {
        all_metrics: {
          cte: structuredQueryToNode(
            prependMissingGroupByDimensions({
              from: table,
              select: [{ as: { grouping: { grouping: {} }, total: 'sum(Duration)' } }],
              group_by: {
                grouping_sets: {
                  by_service: ['ServiceName'],
                  total: [],
                },
              },
            }),
          ),
        },
      },
      from: 'all_metrics',
      where: "grouping = 'by_service'",
      select: ['ServiceName', 'total'],
      order_by: { by: { ServiceName: 'ASC' } },
    });

    expect(rows).toEqual([
      { ServiceName: 'api', total: 500 },
      { ServiceName: 'web', total: 400 },
    ]);
  });

  it('the positional form yields the set index as the label', async () => {
    const table = await createTable('spans', 'ServiceName Nullable(String)');
    await insertRows(table, [
      { ServiceName: 'web' },
      { ServiceName: 'web' },
      { ServiceName: 'api' },
    ]);

    const rows = await execute({
      from: table,
      select: [{ as: { grouping: { grouping: {} }, n: 'count()' } }],
      group_by: { grouping_sets: [['ServiceName'], []] },
      order_by: 'grouping ASC, ServiceName ASC',
    });

    expect(rows).toEqual([
      { ServiceName: 'api', grouping: '0', n: 1 },
      { ServiceName: 'web', grouping: '0', n: 2 },
      { ServiceName: null, grouping: '1', n: 3 },
    ]);
  });
});
