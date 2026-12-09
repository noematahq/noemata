import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import type { Snapshot, SnapshotNode } from '../../../blocks/runtime/snapshot.ts';
import { CANONICAL_DATASET, CANONICAL_SERVICES, serviceDataset } from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { elementProps } from '../helpers/element_readers.ts';
import { PROBE_ELEMENT_TYPE, probe, readProbeValue } from '../../../runner/probe_block.ts';
import { filterByService } from '../helpers/reference.ts';
import { withFrame } from '../helpers/scenario.ts';
import { findNodesByType } from '../helpers/snapshot.ts';
import { singleRow, tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/**
 * Query-backed interactions: an interaction handler changes what the engine
 * queries, and we assert the re-queried output. Database-invariant interaction
 * state machines (drawer/switch/checkbox/tabs/pagination open-close-select) are
 * covered by their `*_reducer.test.ts` unit tests; the cases here each feed an
 * interaction into a real query: a row-click opening a detail drawer over a
 * queried table, a search filter re-scoping a sibling query, and a
 * `@block/field_filter` selection scoping every sibling query through the
 * surrounding filter context.
 */
export function runInteractionsSuite(get: GetSuiteContext): void {
  describe('interactions (runtime tier)', () => {
    it('opens a row-detail drawer on row click', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT ServiceName FROM ${data.tableName('traces')} ORDER BY ServiceName LIMIT 1`,
              },
              columns: [{ title: 'Service', value: 'ServiceName' }],
              row_trigger: {
                click: { '@block/drawer': { title: 'Row', '@block/text': 'row detail' } },
              },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(serviceDataset('web'));
          const first = await harness.settlePage();
          expect(harness.errors).toEqual([]);
          const table = elementProps(first, '@element/table');
          expect((table.children as { detail?: unknown }).detail ?? null).toBeNull();

          (table.onRowClick as (index: number) => void)(0);
          const second = await harness.resettle();
          const detail = (
            elementProps(second, '@element/table').children as { detail: SnapshotNode | null }
          ).detail;
          expect(detail?.type).toBe('@element/drawer');
          expect(detail?.props?.open).toBe(true);
        },
      );
    });

    it('filters a sibling query through the filter context', async () => {
      // `@block/search` commits its filter synchronously via `onFilterChange`
      // (no autocomplete), which the surrounding `@block/filter_context`
      // applies to descendant queries.
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/filter_context': {
              table: data.tableName('traces'),
              block: {
                '@block/column': [
                  { '@block/search': {} },
                  probe({
                    '@expr/query': `SELECT count(*) AS cnt FROM ${data.tableName('traces')}`,
                  }),
                ],
              },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const first = await harness.settlePage();
          expect(harness.errors).toEqual([]);
          expect(tableToRows(readProbeValue<Table>(first), { columns: ['cnt'] })).toEqual([
            { cnt: CANONICAL_DATASET.spans.length },
          ]);

          (
            elementProps(first, '@element/search').onFilterChange as (
              filter: { expression: string } | undefined,
            ) => void
          )({ expression: "ServiceName = 'web'" });
          const second = await harness.resettle();
          expect(tableToRows(readProbeValue<Table>(second), { columns: ['cnt'] })).toEqual([
            { cnt: filterByService(CANONICAL_DATASET.spans, 'web').length },
          ]);
        },
      );
    });

    it('recovers a query the filter broke, once the filter is removed', async () => {
      // A filter naming a column the query's table doesn't have fails the
      // query, and an rxjs error is terminal — the block loses the very
      // subscription that would tell it the filter went away. Recovery comes
      // from the other side: the `@block/filter_context` scope that published
      // the filter set calls `Engine.resetErroredNodes()` when it changes.
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/filter_context': {
              table: data.tableName('traces'),
              block: {
                '@block/column': [
                  { '@block/search': {} },
                  probe({
                    '@expr/query': `SELECT count(*) AS cnt FROM ${data.tableName('traces')}`,
                  }),
                ],
              },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const commitFilter = (snapshot: Snapshot, expression: string | undefined): void => {
            (
              elementProps(snapshot, '@element/search').onFilterChange as (
                filter: { expression: string } | undefined,
              ) => void
            )(expression === undefined ? undefined : { expression });
          };

          const first = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          commitFilter(first, "NoSuchColumn = 'web'");
          const broken = await harness.resettle();
          expect(harness.errors.length).toBeGreaterThan(0);
          expect(broken.errorCount).toBe(1);

          commitFilter(broken, undefined);
          const recovered = await harness.resettle();
          expect(recovered.errorCount).toBe(0);
          expect(tableToRows(readProbeValue<Table>(recovered), { columns: ['cnt'] })).toEqual([
            { cnt: CANONICAL_DATASET.spans.length },
          ]);
        },
      );
    });

    it('applies a field_filter selection as a global filter scoping every sibling query', async () => {
      // `@block/field_filter` pushes its multi-select into the surrounding
      // `@block/filter_context`, which scopes every descendant query. Two
      // independent sibling queries (a row count and a distinct-service count)
      // both re-run, scoped to the selected service — proving the selection
      // applies globally rather than to a single query.
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/filter_context': {
              table: data.tableName('traces'),
              block: {
                '@block/column': [
                  { '@block/field_filter': { field: 'ServiceName', placeholder: 'Service…' } },
                  probe({
                    '@expr/query': `SELECT count(*) AS cnt FROM ${data.tableName('traces')}`,
                  }),
                  probe({
                    '@expr/query': `SELECT count(DISTINCT ServiceName) AS services FROM ${data.tableName('traces')}`,
                  }),
                ],
              },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);

          // The two probes appear in document order: count first, then
          // distinct-service count.
          const readProbes = (snapshot: Snapshot): { cnt: unknown; services: unknown } => {
            const [count, services] = findNodesByType(snapshot, PROBE_ELEMENT_TYPE).map(
              (node) => node.props!.value as Table,
            );
            return {
              cnt: singleRow(count, ['cnt']).cnt,
              services: singleRow(services, ['services']).services,
            };
          };

          const first = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          // Unfiltered: every span, every service.
          expect(readProbes(first)).toEqual({
            cnt: CANONICAL_DATASET.spans.length,
            services: CANONICAL_SERVICES.length,
          });

          // Select a single service — both sibling queries re-run scoped to it.
          (elementProps(first, '@element/option').setSelected as (next: string[]) => void)(['web']);
          const second = await harness.resettle();
          expect(harness.errors).toEqual([]);

          expect(readProbes(second)).toEqual({
            cnt: filterByService(CANONICAL_DATASET.spans, 'web').length,
            services: 1,
          });
        },
      );
    });
  });
}
