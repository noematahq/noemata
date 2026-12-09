import { describe, expect, it } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Table } from '@noemata/table/table.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { elementProps } from '../helpers/element_readers.ts';
import { countByService } from '../helpers/reference.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/** A rendered plot mark carries its resolved data {@link Table}. */
interface PlotMark {
  table: Table;
}

function barPlotPage(traces: string): Block {
  return {
    '@block/plot': {
      bar_y: {
        from: {
          '@expr/query': `SELECT ServiceName, count(*) AS c FROM ${traces} GROUP BY ServiceName ORDER BY ServiceName`,
        },
        x: 'ServiceName',
        y: 'c',
      },
    },
  };
}

/**
 * Charts fed real query results: we read the mark's resolved table, not just
 * "an element exists", so a wrong column mapping or a dropped value is caught.
 * Scalar display blocks (`@block/stat`, `@block/progress`) render from static
 * inputs and are covered by `stat_reducer.test.ts` / `progress_reducer.test.ts`.
 */
export function runChartSuite(get: GetSuiteContext): void {
  describe('charts', () => {
    it("renders a plot whose mark carries the query's data", async () => {
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces'), barPlotPage(data.tableName('traces'))),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const marks = elementProps(snapshot, '@element/plot').marks as PlotMark[];
          expect(marks).toHaveLength(1);
          const expected = countByService(CANONICAL_DATASET.spans).map((group) => ({
            ServiceName: group.ServiceName,
            c: group.count,
          }));
          expect(
            tableToRows(marks[0].table, { columns: ['ServiceName', 'c'], sortBy: ['ServiceName'] }),
          ).toEqual(expected);
        },
      );
    });

    it('renders an empty plot mark when there is no data', async () => {
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces'), barPlotPage(data.tableName('traces'))),
        async ({ harness }) => {
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);
          const marks = elementProps(snapshot, '@element/plot').marks as PlotMark[];
          expect(marks).toHaveLength(1);
          expect(tableToRows(marks[0].table)).toEqual([]);
        },
      );
    });
  });
}
