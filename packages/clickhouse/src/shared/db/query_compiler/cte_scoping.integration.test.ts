import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Query } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q, type QueryNode, type QuerySelectNode } from '@noemata/sql/query_node.ts';
import { structuredQueryToNode } from '@noemata/sql/structured_query_to_node.ts';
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
 * End-to-end proof that table-CTE scoping produces SQL a real ClickHouse
 * engine answers CORRECTLY — the failure this guards against is silent (zero
 * rows, no error), so a text-level assertion alone cannot close it.
 *
 * The shape mirrors the `@otel_collector` host view: a defaulted import alias
 * `otel_metrics_sum` (name == physical table, scoped to the collector's
 * telemetry) beside a renaming alias `host_process_metrics` whose physical
 * table IS `otel_metrics_sum`, scoped to the hostmetrics scraper. ClickHouse
 * resolves a top-level `WITH <name> AS (…)` inside sibling CTE bodies and
 * subqueries, so re-emitting the import's CTE around a query that only reads
 * `host_process_metrics` captured that alias's physical `FROM` and ANDed the
 * two ServiceName filters to zero rows. Nested compile levels (the pagination
 * `count()` wrapper) now ride as `sealed` nodes, and the outer compile emits
 * nothing for them.
 */
describe('table-CTE scoping (ClickHouse integration)', () => {
  let client: ClickHouseClientLike;
  let physicalTable = '';

  beforeAll(async () => {
    client = createTestClient({ sessionId: 'cte-scoping' });
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    physicalTable = `otel_metrics_sum_${suffix}`;

    await client.command({
      query: `CREATE TABLE ${physicalTable} (ServiceName String, MetricName String, Value Float64) ENGINE = MergeTree ORDER BY tuple()`,
    });
    await client.insert({
      table: physicalTable,
      values: [
        { ServiceName: 'otelcol-contrib', MetricName: 'otelcol_process_uptime', Value: 100 },
        { ServiceName: 'hostmetrics', MetricName: 'process.cpu.utilization', Value: 0.5 },
        { ServiceName: 'hostmetrics', MetricName: 'process.memory.usage', Value: 42 },
      ],
      format: 'JSONEachRow',
    });
  });

  afterAll(async () => {
    await client.command({ query: `DROP TABLE IF EXISTS ${physicalTable}` });
    await client.close();
  });

  /** The host view: the defaulted import alias beside the renaming alias. */
  function hostView() {
    return buildView({
      tables: {
        [physicalTable]: tableBinding({ where: "ServiceName = 'otelcol-contrib'" }),
        host_process_metrics: tableBinding({
          table: physicalTable,
          where: "ServiceName = 'hostmetrics'",
        }),
      },
    });
  }

  /** Compile a query node against the host view and run it, inlining identifiers. */
  async function runCompiled(query: QueryNode): Promise<Record<string, unknown>[]> {
    const view = hostView();
    const compiled = compileView(query, view);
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

  /** The inner level a wrapper nests: a single-alias query carrying its own context. */
  function level(sql: string): QuerySelectNode {
    const inner = parsed(sql);
    if (!(inner.kind === 'select')) {
      throw new Error('expected a select');
    }
    return q.uncached.select({ ...inner.body, context: { timezone: 'UTC' } });
  }

  it('reads the renaming alias directly (only its own CTE is emitted)', async () => {
    const rows = await runCompiled(parsed('SELECT MetricName FROM host_process_metrics'));
    expect(rows).toHaveLength(2);
  });

  it('counts through a nested level over the renaming alias (the pagination shape)', async () => {
    // THE regression: the count()-wrapper re-emitted both sibling CTEs, the
    // import's CTE captured the inner `FROM <physical>`, and the intersection
    // of the two ServiceName filters returned __total = 0 — silently. A nested
    // level compiles inside its own WITH, so the parent emits nothing for it.
    const rows = await runCompiled(
      structuredQueryToNode({
        select: [{ as: { __total: 'count()' } }],
        from: level('SELECT MetricName FROM host_process_metrics'),
      }),
    );
    expect(rows.map((row) => Number(row.__total))).toEqual([2]);
  });

  it('counts through a nested level over the defaulted import alias', async () => {
    const rows = await runCompiled(
      structuredQueryToNode({
        select: [{ as: { __total: 'count()' } }],
        from: level(`SELECT MetricName FROM ${physicalTable}`),
      }),
    );
    expect(rows.map((row) => Number(row.__total))).toEqual([1]);
  });
});
