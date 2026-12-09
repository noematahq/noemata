import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { probe, readProbeValue } from '../../../runner/probe_block.ts';
import { filterByService } from '../helpers/reference.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/**
 * Query reactivity: a "selection" binding feeding a query parameter re-runs the
 * query when it changes. Pure binding reactivity (a template re-deriving on a
 * context change) is covered by `handlebars_compiler.test.ts` /
 * `state_compiler.test.ts`; this is the DB-backed path.
 */
export function runReactivitySuite(get: GetSuiteContext): void {
  describe('reactivity', () => {
    it('re-runs a query when a selection binding changes', async () => {
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          const traces = data.tableName('traces');
          const first = await harness.settle({
            '@block/context': {
              id: 'sel',
              extend: { serviceName: { '@expr/state': 'web' } },
              block: probe({
                '@expr/query': {
                  sql: `SELECT count(*) AS cnt FROM ${traces} WHERE ServiceName = {serviceName:String}`,
                },
              }),
            },
          });
          expect(harness.errors).toEqual([]);
          expect(tableToRows(readProbeValue<Table>(first), { columns: ['cnt'] })).toEqual([
            { cnt: filterByService(CANONICAL_DATASET.spans, 'web').length },
          ]);

          harness.blockEngine.getContextById('sel').setBindingValue('serviceName', 'api');
          const second = await harness.resettle();
          expect(tableToRows(readProbeValue<Table>(second), { columns: ['cnt'] })).toEqual([
            { cnt: filterByService(CANONICAL_DATASET.spans, 'api').length },
          ]);
        },
      );
    });
  });
}
