import { describe, expect, it } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { readTable } from '../helpers/element_readers.ts';
import { countByService } from '../helpers/reference.ts';
import { withFrame } from '../helpers/scenario.ts';
import type { GetSuiteContext } from '../suite_context.ts';

function groupedTablePage(traces: string): Block {
  return {
    '@block/table': {
      from: {
        '@expr/query': `SELECT ServiceName, count(*) AS Count FROM ${traces} GROUP BY ServiceName ORDER BY ServiceName`,
      },
      columns: [
        { title: 'Service', value: 'ServiceName' },
        { title: 'Count', value: 'Count' },
      ],
    },
  };
}

/**
 * `@block/table` rendering: the engine turns a query result into header + row
 * cell elements. We read those back and compare to the JS reference.
 */
export function runTableSuite(get: GetSuiteContext): void {
  describe('table rendering (@block/table)', () => {
    it('renders one row per group with header + cells', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), groupedTablePage(data.tableName('traces'))),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const expected = countByService(CANONICAL_DATASET.spans);
          const view = readTable(snapshot);
          expect(view.header).toEqual(['Service', 'Count']);
          expect(view.rows).toEqual(
            expected.map((group) => [group.ServiceName, String(group.count)]),
          );
        },
      );
    });

    it('renders a templated column against each row', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), {
            '@block/table': {
              from: {
                '@expr/query': `SELECT ServiceName FROM ${data.tableName('traces')} GROUP BY ServiceName ORDER BY ServiceName`,
              },
              columns: [{ title: 'Label', template: 'svc:{{ServiceName}}' }],
            },
          }),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const services = [...new Set(CANONICAL_DATASET.spans.map((s) => s.service))].sort();
          const view = readTable(snapshot);
          expect(view.header).toEqual(['Label']);
          expect(view.rows).toEqual(services.map((service) => [`svc:${service}`]));
        },
      );
    });

    it('renders an empty table when there is no data', async () => {
      await withFrame(
        get,
        (data) =>
          tracesViewFrame(data.tableName('traces'), groupedTablePage(data.tableName('traces'))),
        async ({ harness }) => {
          // No ingest — the query returns zero rows.
          const snapshot = await harness.settlePage();
          expect(harness.errors).toEqual([]);

          const view = readTable(snapshot);
          expect(view.header).toEqual(['Service', 'Count']);
          expect(view.rows).toEqual([]);
        },
      );
    });
  });
}
