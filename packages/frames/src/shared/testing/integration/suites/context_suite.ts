import { describe, expect, it } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { CANONICAL_DATASET } from '../fixtures/datasets.ts';
import { tracesViewFrame } from '../fixtures/frames.ts';
import { probe } from '../../../runner/probe_block.ts';
import { readContextValueById } from '../helpers/read_context.ts';
import { withFrame } from '../helpers/scenario.ts';
import { tableToRows } from '../helpers/serialize_table.ts';
import type { GetSuiteContext } from '../suite_context.ts';

/**
 * `@block/context` holding a query result. Pure context semantics (bindings by
 * id, parent/child shadowing, child-node rendering) are covered by
 * `context_reducer.test.ts`; this verifies the DB-backed case — a query bound
 * into a context value and read back by id.
 */
export function runContextSuite(get: GetSuiteContext): void {
  describe('context', () => {
    it('holds a query result as a context value', async () => {
      await withFrame(
        get,
        (data) => tracesViewFrame(data.tableName('traces')),
        async ({ harness, data }) => {
          await data.ingest(CANONICAL_DATASET);
          await harness.settle({
            '@block/context': {
              id: 'data',
              extend: {
                rows: { '@expr/query': `SELECT ServiceName FROM ${data.tableName('traces')}` },
              },
              block: probe({ '@expr/literal': 'noop' }),
            },
          });
          expect(harness.errors).toEqual([]);
          const table = await readContextValueById<Table>(harness.blockEngine, 'data', 'rows');
          expect(tableToRows(table, { columns: ['ServiceName'] })).toHaveLength(
            CANONICAL_DATASET.spans.length,
          );
        },
      );
    });
  });
}
