import { describe, expect, it } from 'vitest';
import type { ElementTableSort } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';
import type { Snapshot, SnapshotNode } from '../../../blocks/runtime/snapshot.ts';
import { CANONICAL_DATASET, CANONICAL_SERVICES } from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { elementProps, readTable } from '../helpers/element_readers.ts';
import { withFrame } from '../helpers/scenario.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/**
 * `@block/table` with `overflow.pagination` wraps its `from` in an
 * `@expr/unbound_query` carrying `LIMIT page_size + 1 OFFSET …` (the page plus
 * one row that tells whether a next page exists). With a `sort` active, the
 * query also carries `order_by`. An in-memory `from` runs a parallel
 * `select: { as: { __total: count() } }` for the total. These results require a
 * database round-trip, so integration tests assert the page content, total,
 * and sort against query results.
 *
 * Reducer-side semantics that don't need a real query result (the
 * `sort` state machine, element shape when `sort` is omitted,
 * `scrollable` + listener slots in scroll mode, default-overflow shape)
 * are covered by `table_reducer.test.ts`.
 */
export function runPaginationSuite(get: GetSuiteContext): void {
  describe('table pagination + sort (@block/table)', () => {
    /**
     * Total span count in the canonical dataset. The fixture wires
     * 12 + 8 + 5 = 25, but recompute it here so the tests don't bake
     * in a magic number.
     */
    const totalSpans = CANONICAL_DATASET.spans.length;

    it('renders the first page and a total for an in-memory result', async () => {
      const pageSize = 10;

      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT ServiceName, Timestamp FROM ${data.tableName('traces')} ORDER BY Timestamp`,
              },
              columns: [
                { title: 'Service', value: 'ServiceName' },
                { title: 'Timestamp', value: 'Timestamp' },
              ],
              overflow: { pagination: { page_size: { '@expr/state': pageSize } } },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const tableView = readTable(snapshot);
          expect(tableView.header).toEqual(['Service', 'Timestamp']);
          // First page: `pageSize` rows.
          expect(tableView.rows).toHaveLength(pageSize);

          const tableEl = elementProps(snapshot, '@element/table');
          const paginationNode = (tableEl.children as { pagination: SnapshotNode | null })
            .pagination;
          expect(paginationNode?.type).toBe('@element/pagination');
          expect(paginationNode?.props).toMatchObject({
            page: 0,
            rowCount: pageSize,
            hasNext: true,
            total: totalSpans,
            compact: false,
          });
        },
      );
    });

    it('navigates to the next page when onPageChange fires', async () => {
      const pageSize = 10;

      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT ServiceName, Timestamp FROM ${data.tableName('traces')} ORDER BY Timestamp`,
              },
              columns: [
                { title: 'Service', value: 'ServiceName' },
                { title: 'Timestamp', value: 'Timestamp' },
              ],
              overflow: { pagination: { page_size: { '@expr/state': pageSize } } },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const first = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const firstRows = readTable(first).rows;
          expect(firstRows).toHaveLength(pageSize);

          const firstPagination = (
            elementProps(first, '@element/table').children as { pagination: SnapshotNode }
          ).pagination;
          const onPageChange = firstPagination.props!.onPageChange as (page: number) => void;
          onPageChange(1);
          const second = await harness.resettle();

          const secondPagination = (
            elementProps(second, '@element/table').children as { pagination: SnapshotNode }
          ).pagination;
          expect(secondPagination.props).toMatchObject({ page: 1 });

          const secondRows = readTable(second).rows;
          expect(secondRows).toHaveLength(pageSize);
          // The next page must not repeat the first page.
          expect(secondRows).not.toEqual(firstRows);
        },
      );
    });

    it('emits a partial last page and a clean total', async () => {
      const pageSize = 10;
      const expectedLastPage = Math.ceil(totalSpans / pageSize) - 1;
      const expectedLastPageSize = totalSpans - expectedLastPage * pageSize;

      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT ServiceName FROM ${data.tableName('traces')} ORDER BY Timestamp`,
              },
              columns: [{ title: 'Service', value: 'ServiceName' }],
              overflow: { pagination: { page_size: { '@expr/state': pageSize } } },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const first = await harness.settlePage();

          const firstPagination = (
            elementProps(first, '@element/table').children as { pagination: SnapshotNode }
          ).pagination;
          (firstPagination.props!.onPageChange as (page: number) => void)(expectedLastPage);
          const last = await harness.resettle();
          expect(harness.errors).toEqual([]);

          expect(readTable(last).rows).toHaveLength(expectedLastPageSize);
        },
      );
    });

    it('clamps an out-of-range seeded page into bounds', async () => {
      const pageSize = 10;
      const lastPage = Math.ceil(totalSpans / pageSize) - 1;
      const lastPageSize = totalSpans - lastPage * pageSize;

      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT ServiceName FROM ${data.tableName('traces')} ORDER BY Timestamp`,
              },
              columns: [{ title: 'Service', value: 'ServiceName' }],
              overflow: {
                pagination: {
                  page_size: { '@expr/state': pageSize },
                  // Deep link / restored history parked far past the last page.
                  page: { '@expr/state': 99 },
                },
              },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          // The in-memory `from` has a total, so once the count lands the parked
          // page clamps to the last valid index and the corrective page fetch
          // returns the real last page.
          const pagination = (
            elementProps(snapshot, '@element/table').children as { pagination: SnapshotNode }
          ).pagination;
          expect(pagination.props).toMatchObject({
            page: lastPage,
            rowCount: lastPageSize,
            hasNext: false,
            total: totalSpans,
          });
          expect(readTable(snapshot).rows).toHaveLength(lastPageSize);
        },
      );
    });

    it('pages a database `from` with prev/next and steps back to page 0 past the end', async () => {
      const pageSize = 10;

      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                query: `SELECT ServiceName FROM ${data.tableName('traces')} ORDER BY Timestamp`,
              },
              columns: [{ title: 'Service', value: 'ServiceName' }],
              overflow: {
                pagination: {
                  page_size: { '@expr/state': pageSize },
                  page: { '@expr/state': 99 },
                },
              },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          // Page 99 is empty and there is no total, so the table steps back to
          // page 0; its page-plus-one fetch shows that a next page exists.
          const pagination = (
            elementProps(snapshot, '@element/table').children as { pagination: SnapshotNode }
          ).pagination;
          expect(pagination.props).toMatchObject({
            page: 0,
            rowCount: pageSize,
            hasNext: true,
            total: null,
          });
          expect(readTable(snapshot).rows).toHaveLength(pageSize);
        },
      );
    });

    it('seeded sort orders the result at the data layer (ASC)', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT DISTINCT ServiceName FROM ${data.tableName('traces')}`,
              },
              columns: [{ title: 'Service', value: 'ServiceName' }],
              sort: {
                column: { '@expr/state': 'ServiceName' },
                direction: { '@expr/state': 'ASC' },
              },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const services = readTable(snapshot).rows.map((row) => row[0]);
          // `CANONICAL_SERVICES` is sorted ASC by construction.
          expect(services).toEqual([...CANONICAL_SERVICES]);
        },
      );
    });

    it('seeded sort DESC reverses the order', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT DISTINCT ServiceName FROM ${data.tableName('traces')}`,
              },
              columns: [{ title: 'Service', value: 'ServiceName' }],
              sort: {
                column: { '@expr/state': 'ServiceName' },
                direction: { '@expr/state': 'DESC' },
              },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const services = readTable(snapshot).rows.map((row) => row[0]);
          expect(services).toEqual([...CANONICAL_SERVICES].reverse());
        },
      );
    });

    it('clicking a header sorts at the data layer and flips on re-click', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT DISTINCT ServiceName FROM ${data.tableName('traces')}`,
              },
              columns: [{ title: 'Service', value: 'ServiceName' }],
              sort: {},
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const first = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const sortOf = (snapshot: Snapshot) =>
            (elementProps(snapshot, '@element/table') as { sort: ElementTableSort }).sort;

          // First click → ASC at the data layer.
          sortOf(first).onSort!('ServiceName');
          const asc = await harness.resettle();
          expect(sortOf(asc)).toMatchObject({ column: 'ServiceName', direction: 'ASC' });
          expect(readTable(asc).rows.map((row) => row[0])).toEqual([...CANONICAL_SERVICES]);

          // Re-click → DESC.
          sortOf(asc).onSort!('ServiceName');
          const desc = await harness.resettle();
          expect(sortOf(desc)).toMatchObject({ column: 'ServiceName', direction: 'DESC' });
          expect(readTable(desc).rows.map((row) => row[0])).toEqual(
            [...CANONICAL_SERVICES].reverse(),
          );
        },
      );
    });

    it('sort + pagination compose: sorted full result, then sliced', async () => {
      const pageSize = 5;

      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT ServiceName, Duration FROM ${data.tableName('traces')}`,
              },
              columns: [
                { title: 'Service', value: 'ServiceName' },
                { title: 'Duration', value: 'Duration' },
              ],
              overflow: { pagination: { page_size: { '@expr/state': pageSize } } },
              sort: {
                column: { '@expr/state': 'Duration' },
                direction: { '@expr/state': 'DESC' },
              },
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          // The wrap sorts the whole dataset by Duration DESC before
          // slicing, so the first `pageSize` rows must be the largest
          // `pageSize` durations across every service.
          const durations = readTable(snapshot)
            .rows.map((row) => Number(row[1]))
            .filter((value) => Number.isFinite(value));
          expect(durations).toHaveLength(pageSize);

          // ClickHouse stores Duration in nanoseconds; the relative
          // order is what we're asserting, not the unit.
          const ranked = [...durations].sort((a, b) => b - a);
          expect(ranked).toEqual(durations);
        },
      );
    });

    it('a sort change resets pagination to the first page', async () => {
      const pageSize = 10;

      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT ServiceName, Duration FROM ${data.tableName('traces')} ORDER BY Timestamp`,
              },
              columns: [
                { title: 'Service', value: 'ServiceName' },
                { title: 'Duration', value: 'Duration' },
              ],
              overflow: { pagination: { page_size: { '@expr/state': pageSize } } },
              sort: {},
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const first = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const paginationOf = (snapshot: Snapshot) =>
            (elementProps(snapshot, '@element/table').children as { pagination: SnapshotNode })
              .pagination;
          const sortOf = (snapshot: Snapshot) =>
            (elementProps(snapshot, '@element/table') as { sort: ElementTableSort }).sort;

          // Page to the second page.
          (paginationOf(first).props!.onPageChange as (page: number) => void)(1);
          const paged = await harness.resettle();
          expect(paginationOf(paged).props).toMatchObject({ page: 1 });

          // Sorting starts a new session → the page snaps back to 0, and the
          // rows are the first slice of the freshly-sorted result.
          sortOf(paged).onSort!('Duration');
          const sorted = await harness.resettle();
          expect(harness.errors).toEqual([]);
          expect(paginationOf(sorted).props).toMatchObject({ page: 0 });
          expect(sortOf(sorted)).toMatchObject({ column: 'Duration', direction: 'ASC' });

          // First page of an ASC sort = the smallest durations, in order.
          const durations = readTable(sorted)
            .rows.map((row) => Number(row[1]))
            .filter((value) => Number.isFinite(value));
          expect(durations).toHaveLength(pageSize);
          expect(durations).toEqual([...durations].sort((a, b) => a - b));
        },
      );
    });

    it('emits a single-page control when there is no data', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT ServiceName FROM ${data.tableName('traces')}`,
              },
              columns: [{ title: 'Service', value: 'ServiceName' }],
              overflow: { pagination: { page_size: { '@expr/state': 10 } } },
            },
          }),
        async ({ harness }) => {
          // No ingest — the count and page queries both run against an
          // empty table.
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          expect(readTable(snapshot).rows).toEqual([]);

          const paginationNode = (
            elementProps(snapshot, '@element/table').children as { pagination: SnapshotNode }
          ).pagination;
          // Matches `@block/pagination`'s no-data convention.
          expect(paginationNode.props).toMatchObject({
            page: 0,
            rowCount: 0,
            hasNext: false,
            total: 0,
          });
        },
      );
    });
  });
}
