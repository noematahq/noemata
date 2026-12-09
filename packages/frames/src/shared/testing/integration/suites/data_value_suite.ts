import { describe, expect, it } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { Table } from '@noemata/table/table.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import { tracesScalarFrame, tracesViewFrame, type FrameFixture } from '../fixtures/frames.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import {
  countBySpanKind,
  countByStatusCode,
  filterByStatus,
  serviceAggregates,
} from '../helpers/reference.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows, type TableToRowsOptions } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/**
 * Data correctness observed through the render engine: a `@block/probe`
 * evaluates `@expr/query` against the canonical dataset and we read the
 * resulting `Table`. Expectations are recomputed in JS from the same records.
 *
 * A deliberate mix of forms: the structured `{ from, select, group_by,
 * order_by }` form (lowered to SQL per-dialect by the engine — the portable
 * path a DuckDB/Doris database must satisfy) and raw SQL text (also supported).
 * Storage-shaped values (status code, duration unit) come from the database's
 * declared {@link import('../frames_integration_context.ts').TelemetryConventions}.
 */
export function runDataValueSuite(get: GetSuiteContext): void {
  /** Ingest the canonical dataset, settle one probe-wrapped query, read rows. */
  async function canonicalQuery(
    buildProbe: (traces: string) => AbstractBlock,
    rowOptions?: TableToRowsOptions,
    frameFor: (traces: string) => FrameFixture = tracesViewFrame,
  ): Promise<Record<string, unknown>[]> {
    let rows: Record<string, unknown>[] = [];
    await withFrame(
      get,
      (data) => frameFor(data.tableName('traces')),
      async ({ harness, data }) => {
        await data.ingest(CANONICAL_DATASET);
        const snapshot = await harness.settle(buildProbe(data.tableName('traces')));
        expect(harness.errors).toEqual([]);
        rows = tableToRows(readProbeValue<Table>(snapshot), rowOptions);
      },
    );
    return rows;
  }

  describe('data values (@expr/query through the engine)', () => {
    it('counts all ingested spans (structured query)', async () => {
      const rows = await canonicalQuery(
        (t) => probe({ '@expr/query': { from: t, select: { as: { cnt: 'count(*)' } } } }),
        { columns: ['cnt'] },
      );
      expect(rows).toEqual([{ cnt: CANONICAL_DATASET.spans.length }]);
    });

    it('aggregates count/sum/min/max of duration per service (structured query)', async () => {
      const { conventions } = get();
      const rows = await canonicalQuery(
        (t) =>
          probe({
            '@expr/query': {
              from: t,
              select: {
                as: {
                  ServiceName: 'ServiceName',
                  cnt: 'count(*)',
                  sumDur: 'sum(Duration)',
                  minDur: 'min(Duration)',
                  maxDur: 'max(Duration)',
                },
              },
              group_by: 'ServiceName',
              order_by: { by: { ServiceName: 'ASC' } },
            },
          }),
        { columns: ['ServiceName', 'cnt', 'sumDur', 'minDur', 'maxDur'], sortBy: ['ServiceName'] },
      );
      const expected = serviceAggregates(CANONICAL_DATASET.spans, conventions).map((aggregate) => ({
        ServiceName: aggregate.ServiceName,
        cnt: aggregate.count,
        sumDur: aggregate.sumDuration,
        minDur: aggregate.minDuration,
        maxDur: aggregate.maxDuration,
      }));
      expect(rows).toEqual(expected);
    });

    it('computes average duration per service (raw SQL)', async () => {
      const { conventions } = get();
      const rows = await canonicalQuery(
        (t) =>
          probe({
            '@expr/query': `SELECT ServiceName, avg(Duration) AS avgDur FROM ${t} GROUP BY ServiceName ORDER BY ServiceName`,
          }),
        { columns: ['ServiceName', 'avgDur'], sortBy: ['ServiceName'] },
      );
      const expected = serviceAggregates(CANONICAL_DATASET.spans, conventions);
      expect(rows.map((row) => row.ServiceName)).toEqual(expected.map((a) => a.ServiceName));
      rows.forEach((row, index) => {
        expect(row.avgDur as number).toBeCloseTo(expected[index].avgDuration, 3);
      });
    });

    it('filters errored spans via a WHERE clause (raw SQL)', async () => {
      const { conventions } = get();
      const errorCode = conventions.statusCode('error');
      const rows = await canonicalQuery(
        (t) =>
          probe({
            '@expr/query': `SELECT count(*) AS cnt FROM ${t} WHERE StatusCode = '${errorCode}'`,
          }),
        { columns: ['cnt'] },
      );
      expect(rows).toEqual([{ cnt: filterByStatus(CANONICAL_DATASET.spans, 'error').length }]);
    });

    it('groups counts by status code (raw SQL)', async () => {
      const { conventions } = get();
      const rows = await canonicalQuery(
        (t) =>
          probe({
            '@expr/query': `SELECT StatusCode, count(*) AS cnt FROM ${t} GROUP BY StatusCode ORDER BY StatusCode`,
          }),
        { columns: ['StatusCode', 'cnt'], sortBy: ['StatusCode'] },
      );
      expect(rows).toEqual(countByStatusCode(CANONICAL_DATASET.spans, conventions));
    });

    it('groups counts by span kind (raw SQL)', async () => {
      const { conventions } = get();
      const rows = await canonicalQuery(
        (t) =>
          probe({
            '@expr/query': `SELECT SpanKind, count(*) AS cnt FROM ${t} GROUP BY SpanKind ORDER BY SpanKind`,
          }),
        { columns: ['SpanKind', 'cnt'], sortBy: ['SpanKind'] },
      );
      expect(rows).toEqual(countBySpanKind(CANONICAL_DATASET.spans, conventions));
    });

    it('counts distinct services (structured query)', async () => {
      const rows = await canonicalQuery(
        (t) =>
          probe({
            '@expr/query': { from: t, select: { as: { svcs: 'count(DISTINCT ServiceName)' } } },
          }),
        { columns: ['svcs'] },
      );
      const expected = new Set(CANONICAL_DATASET.spans.map((s) => s.service)).size;
      expect(rows).toEqual([{ svcs: expected }]);
    });

    it('orders and limits rows (raw SQL)', async () => {
      const { conventions } = get();
      const rows = await canonicalQuery(
        (t) =>
          probe({
            '@expr/query': `SELECT Duration FROM ${t} ORDER BY Duration DESC, ServiceName ASC LIMIT 3`,
          }),
        { columns: ['Duration'] },
      );
      const expectedTop = CANONICAL_DATASET.spans
        .map((s) => conventions.durationValue(s.durationMs))
        .sort((a, b) => b - a)
        .slice(0, 3);
      expect(rows.map((row) => row.Duration)).toEqual(expectedTop);
    });

    it('bounds rows with a context-driven limit/offset value expression (structured query)', async () => {
      const { conventions } = get();
      // The structured `limit` is an `@expr/*` value expression resolved to a
      // present `[limit, offset]` before compilation and inlined as
      // `LIMIT 3 OFFSET 2` (#98). Driving it from a seeded context binding proves
      // the resolved value reaches generated SQL and bounds the live result set.
      const rows = await canonicalQuery(
        (t) => ({
          '@block/context': {
            extend: { page: { '@expr/literal': [3, 2] } },
            block: probe({
              '@expr/query': {
                from: t,
                select: { as: { Duration: 'Duration' } },
                order_by: { by: { Duration: 'DESC', ServiceName: 'ASC' } },
                limit: { '@expr/get_context': 'page' },
              },
            }),
          },
        }),
        { columns: ['Duration'] },
      );
      const orderedDurations = CANONICAL_DATASET.spans
        .map((s) => conventions.durationValue(s.durationMs))
        .sort((a, b) => b - a);
      // Skip the top 2 (offset), take the next 3 (limit).
      expect(rows.map((row) => row.Duration)).toEqual(orderedDurations.slice(2, 5));
    });

    it('resolves a view-level scalar binding inside a query', async () => {
      const { conventions } = get();
      // `DurationValue` is not a physical column; the query only works if the
      // view's `with` binding is substituted by the compiler.
      const rows = await canonicalQuery(
        (t) => probe({ '@expr/query': `SELECT avg(DurationValue) AS avgDur FROM ${t}` }),
        { columns: ['avgDur'] },
        tracesScalarFrame,
      );
      const spans = CANONICAL_DATASET.spans;
      const expectedAvg =
        spans.reduce((acc, span) => acc + conventions.durationValue(span.durationMs), 0) /
        spans.length;
      expect(rows[0].avgDur as number).toBeCloseTo(expectedAvg, 3);
    });

    it('filters by a span attribute via map access (raw SQL)', async () => {
      // Map-column access is dialect-specific; this is the ClickHouse form.
      const rows = await canonicalQuery(
        (t) =>
          probe({
            '@expr/query': `SELECT count(*) AS cnt FROM ${t} WHERE SpanAttributes['deployment.environment'] = 'production'`,
          }),
        { columns: ['cnt'] },
      );
      const expected = CANONICAL_DATASET.spans.filter(
        (s) => s.attributes?.['deployment.environment'] === 'production',
      ).length;
      expect(rows).toEqual([{ cnt: expected }]);
    });

    it('queries an inline (non-query) table supplied in from:', async () => {
      // `from:` is a non-query `@expr/data_table` expression, not a SQL
      // identifier or a sub-`@expr/query`. The resolver lifts it to a `Table`,
      // binds it under a stable `__inline_from` id, and forwards it to the engine
      // as inline external data (#77); the database then runs the WHERE/ORDER BY
      // against that inline table. Distinct from the canonical-dataset cases:
      // here the *source itself* is client-supplied, exercising the
      // external-table round-trip rather than a physical view table.
      const catalog = [
        { ServiceName: 'web', tier: 'frontend' },
        { ServiceName: 'api', tier: 'backend' },
        { ServiceName: 'db', tier: 'backend' },
      ];
      const rows = await canonicalQuery(
        () =>
          probe({
            '@expr/query': {
              from: { '@expr/data_table': catalog },
              select: { as: { ServiceName: 'ServiceName', tier: 'tier' } },
              where: "tier = 'backend'",
              order_by: { by: { ServiceName: 'ASC' } },
            },
          }),
        { columns: ['ServiceName', 'tier'], sortBy: ['ServiceName'] },
      );
      const expected = catalog
        .filter((entry) => entry.tier === 'backend')
        .sort((a, b) => a.ServiceName.localeCompare(b.ServiceName));
      expect(rows).toEqual(expected);
    });
  });
}
