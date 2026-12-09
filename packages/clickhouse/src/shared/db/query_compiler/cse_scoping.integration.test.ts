import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import type { Query } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { tableBinding } from '@noemata/frames/shared/testing/view_fixtures.ts';
import { compileView } from '@noemata/frames/shared/testing/compile_view.ts';
import { createTestClient } from '../../testing/test_client.ts';
import type { ClickHouseClientLike } from '../clickhouse_client_like.ts';
import { buildView } from '../../testing/clickhouse_view_fixtures.ts';

/** A raw statement as the compiler receives it: parsed at the boundary. */
function parsed(query: Query): QueryNode {
  const fragment = toFragmentObject(query);
  return clickhouseDialect.parseOrThrow(q.uncached, fragment.sql, fragment.parameters);
}

/**
 * End-to-end proof that per-FROM-table CSE scoping produces SQL a real
 * ClickHouse engine ACCEPTS — the unit tests assert compiled text, which by
 * itself let an earlier cut pass while the query still failed at execution.
 *
 * The shape mirrors `@opentelemetry/views/combined`: the sum table's `Sum`
 * scalar (`sum(Value)`) collides by name with the histogram table's physical
 * `Sum` column, which the histogram's `Hist*` scalars read. If the sum view's
 * aggregate is promoted into a histogram query, ClickHouse resolves the CSE
 * name globally and the histogram query dies with `Unknown identifier Value`.
 */
describe('per-table CSE scoping (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  const tablesToCleanup: string[] = [];
  let sumTable = '';
  let histTable = '';

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'cse-scoping' });
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    sumTable = `otel_metrics_sum_${suffix}`;
    histTable = `otel_metrics_histogram_${suffix}`;
    tablesToCleanup.push(sumTable, histTable);

    await client.command({
      query: `CREATE TABLE ${sumTable} (MetricName String, Value Float64) ENGINE = MergeTree ORDER BY tuple()`,
    });
    await client.command({
      query: `CREATE TABLE ${histTable} (MetricName String, Sum Float64, Count UInt64) ENGINE = MergeTree ORDER BY tuple()`,
    });
    await client.insert({
      table: sumTable,
      values: [{ MetricName: 'm', Value: 10 }],
      format: 'JSONEachRow',
    });
    await client.insert({
      table: histTable,
      values: [{ MetricName: 'm', Sum: 20, Count: 4 }],
      format: 'JSONEachRow',
    });
  });

  afterAll(async () => {
    for (const table of tablesToCleanup) {
      await client.command({ query: `DROP TABLE IF EXISTS ${table}` });
    }
    await client.close();
  });

  /**
   * The combined view: sum table exposes `Sum = sum(Value)`; histogram table
   * exposes `HistSum`/`HistAvg` over its *physical* `Sum`/`Count` columns.
   */
  function combinedView() {
    return buildView({
      tables: {
        [sumTable]: tableBinding({ scalars: { Sum: 'sum(Value)' } }),
        [histTable]: tableBinding({
          scalars: {
            HistSum: 'sum(Sum)',
            HistAvg: 'sum(Sum) / nullif(sum(Count), 0)',
          },
        }),
      },
    });
  }

  /** Compile a query against the combined view and run it, inlining identifiers. */
  async function runCompiled(sql: string): Promise<Record<string, unknown>[]> {
    const view = combinedView();
    const compiled = compileView(parsed(sql), view);
    // The engine inlines `{name:Identifier}` client-side; do the same so the
    // query reaches the backend as plain SQL, and forward any residual params.
    let text = compiled.sql;
    const params: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(compiled.parameters ?? {})) {
      const token = `{${name}:Identifier}`;
      if (text.includes(token)) {
        text = text.replaceAll(token, String(value));
      } else {
        params[name] = value;
      }
    }
    const result = await client.query({ query: text, query_params: params, format: 'JSONEachRow' });
    return (await result.json()) as Record<string, unknown>[];
  }

  it('runs a single-table histogram query (HistAvg over the physical Sum column)', async () => {
    const rows = await runCompiled(`SELECT HistAvg FROM ${histTable}`);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].HistAvg)).toBe(5);
  });

  it('runs a histogram query that filters on the sum table via a subquery', async () => {
    // The regression this rework fixes: otel_metrics_sum is named only in the
    // subquery, so its `sum(Value) AS Sum` must not be promoted. Before the fix
    // this threw `Unknown identifier Value`; now it executes.
    const rows = await runCompiled(
      `SELECT HistAvg FROM ${histTable} WHERE MetricName IN (SELECT MetricName FROM ${sumTable})`,
    );
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].HistAvg)).toBe(5);
  });

  it('still runs a query that reads the sum table itself', async () => {
    const rows = await runCompiled(`SELECT Sum FROM ${sumTable}`);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].Sum)).toBe(10);
  });
});
